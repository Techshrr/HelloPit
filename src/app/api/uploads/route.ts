import crypto from "node:crypto";
import { UploadAssetMetaSchema } from "@/contracts/forum";
import { AppError } from "@/lib/http/errors";
import { apiOk, withApiHandler } from "@/lib/http/response";
import { executeIdempotent, requireIdempotencyKey } from "@/modules/community";
import { MAX_UPLOAD_BYTES, uploadImageAsset } from "@/modules/media";
import {
  assertWriteRequestSecurity,
  requireAuthenticatedSession,
  resolveAppUrl,
  resolveAuthCookieNames,
} from "@/modules/identity/http-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApiHandler(
  async (request, { requestId }) => {
    const appUrl = resolveAppUrl(request);
    const names = resolveAuthCookieNames(appUrl);
    const session = await requireAuthenticatedSession(request, { appUrl });
    assertWriteRequestSecurity({ request, names, session, appUrl });
    const idemKey = requireIdempotencyKey(request);

    const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("multipart/form-data")) {
      throw new AppError("UNSUPPORTED_MEDIA", {
        message: "图片上传必须使用 multipart/form-data",
      });
    }

    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > MAX_UPLOAD_BYTES + 256 * 1024) {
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
    if (fileEntry.size > MAX_UPLOAD_BYTES) {
      throw new AppError("TOO_LARGE", {
        message: "单张图片大小不能超过 5 MiB",
        details: { maxBytes: MAX_UPLOAD_BYTES },
      });
    }

    const rawPurpose = formData.get("purpose");
    const rawAlt = formData.get("alt");
    const meta = UploadAssetMetaSchema.parse({
      purpose: typeof rawPurpose === "string" ? rawPurpose : "",
      ...(typeof rawAlt === "string" && rawAlt.trim().length > 0 ? { alt: rawAlt } : {}),
    });

    if (meta.purpose === "brand" && session.user.role !== "admin" && session.user.role !== "owner") {
      throw new AppError("FORBIDDEN", {
        message: "仅管理员或所有者可上传站点品牌资源",
      });
    }

    const rawBuffer = Buffer.from(await fileEntry.arrayBuffer());
    const contentDigest = crypto.createHash("sha256").update(rawBuffer).digest("hex");

    const idem = await executeIdempotent({
      scope: `u:${session.user.id}:POST:/api/uploads`,
      idemKey,
      requestPayload: {
        purpose: meta.purpose,
        alt: meta.alt ?? null,
        size: rawBuffer.byteLength,
        name: fileEntry.name,
        digest: contentDigest,
      },
      handler: () =>
        uploadImageAsset({
          ownerId: session.user.id,
          purpose: meta.purpose,
          alt: meta.alt,
          rawBuffer,
        }),
    });

    return apiOk(idem.data, requestId, { status: idem.statusCode, noStore: true });
  },
  { routeName: "uploads.create", noStore: true },
);
