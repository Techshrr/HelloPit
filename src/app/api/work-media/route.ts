import crypto from "node:crypto";
import { z } from "zod";
import { DecimalIdSchema } from "@/contracts/common";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { executeIdempotent, requireIdempotencyKey } from "@/modules/community";
import {
  assertWriteRequestSecurity,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";
import {
  MAX_WORK_MEDIA_BYTES,
  getWorksFeatures,
  uploadWorkMediaToQuarantine,
} from "@/modules/works";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WorkMediaUploadMetaSchema = z.strictObject({
  purpose: z.enum(["cover", "step"]).default("cover"),
  workId: DecimalIdSchema.optional(),
  alt: z.string().trim().max(120).optional(),
});

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    // 显式先检查功能开关：未开放作品图片上传时立即返回 403
    const features = await getWorksFeatures({ bypassCache: true });
    if (!features.works || !features.workImageUpload) {
      throw new AppError("FORBIDDEN", {
        message: "站点当前未开放作品图片上传，请使用纯文字步骤或平台受控模块",
      });
    }

    const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("multipart/form-data")) {
      throw new AppError("UNSUPPORTED_MEDIA", {
        message: "作品图片上传必须使用 multipart/form-data",
      });
    }

    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > MAX_WORK_MEDIA_BYTES + 256 * 1024) {
        throw new AppError("TOO_LARGE", {
          message: "上传请求超出大小限制（单图最大 5 MiB）",
        });
      }
    }

    const formData = await request.formData();
    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      throw new AppError("VALIDATION_ERROR", {
        message: "缺少上传文件字段 file",
        details: { field: "file" },
      });
    }
    if (fileEntry.size > MAX_WORK_MEDIA_BYTES) {
      throw new AppError("TOO_LARGE", {
        message: "单张作品图片大小不能超过 5 MiB",
        details: { maxBytes: MAX_WORK_MEDIA_BYTES },
      });
    }

    const rawPurpose = formData.get("purpose");
    const rawWorkId = formData.get("workId");
    const rawAlt = formData.get("alt");
    const meta = WorkMediaUploadMetaSchema.parse({
      purpose: typeof rawPurpose === "string" && rawPurpose.trim() ? rawPurpose.trim() : "cover",
      ...(typeof rawWorkId === "string" && rawWorkId.trim() ? { workId: rawWorkId.trim() } : {}),
      ...(typeof rawAlt === "string" && rawAlt.trim() ? { alt: rawAlt.trim() } : {}),
    });

    const rawBuffer = Buffer.from(await fileEntry.arrayBuffer());
    const contentDigest = crypto.createHash("sha256").update(rawBuffer).digest("hex");

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/work-media`,
      idemKey,
      statusCode: 202,
      requestPayload: {
        purpose: meta.purpose,
        workId: meta.workId ?? null,
        alt: meta.alt ?? null,
        name: fileEntry.name,
        mime: fileEntry.type,
        size: rawBuffer.byteLength,
        digest: contentDigest,
      },
      handler: () =>
        uploadWorkMediaToQuarantine({
          ownerId: session.user.id,
          workId: meta.workId ?? null,
          purpose: meta.purpose,
          originalFilename: fileEntry.name,
          declaredMime: fileEntry.type,
          alt: meta.alt,
          rawBuffer,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "work-media.upload", noStore: true },
);
