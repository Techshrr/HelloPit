import crypto from "node:crypto";
import sharp, { type Metadata } from "sharp";
import { AppError } from "@/lib/http/errors";
import type { UploadPurposeSchema } from "@/contracts/forum";
import type { z } from "zod";

export type UploadPurpose = z.infer<typeof UploadPurposeSchema>;

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_IMAGE_PIXELS = 20_000_000; // 20 MP
export const MAX_IMAGE_DIMENSION = 8192;
export const POST_IMAGE_MAX_EDGE = 2048;
export const AVATAR_PRIMARY_SIZE = 256;
export const AVATAR_SMALL_SIZE = 64;

const MAX_CONCURRENT_IMAGE_JOBS = 4;
let activeImageJobs = 0;

export type DetectedImageFormat = "jpeg" | "png" | "webp";

export interface ProcessedImageResult {
  primary: {
    buffer: Buffer;
    mime: "image/webp";
    ext: "webp";
    width: number;
    height: number;
    bytes: number;
    digest: string;
  };
  avatarSmall?: {
    buffer: Buffer;
    mime: "image/webp";
    ext: "webp";
    width: number;
    height: number;
    bytes: number;
  };
  detectedFormat: DetectedImageFormat;
}

/**
 * 魔数嗅探（绝不信任客户端 Content-Type 或文件后缀）。
 * 仅允许 JPEG / PNG / WebP（动图在后续 Sharp 解码阶段进一步拒绝）。
 */
export function sniffImageFormat(buffer: Buffer): DetectedImageFormat | null {
  if (!buffer || buffer.byteLength < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }

  // WebP: "RIFF" <4B size> "WEBP"
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }

  return null;
}

/**
 * 纵深检查 WebP 是否包含动画标志位（VP8X bit 1 或 ANIM/ANMF chunk）。
 */
function hasAnimatedWebpSignature(buffer: Buffer): boolean {
  if (buffer.byteLength < 21) return false;
  if (
    buffer.subarray(0, 4).toString("ascii") !== "RIFF" ||
    buffer.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    return false;
  }
  const chunkType = buffer.subarray(12, 16).toString("ascii");
  if (chunkType === "VP8X") {
    const flags = buffer[20] ?? 0;
    if ((flags & 0x02) !== 0) return true;
  }
  if (buffer.includes(Buffer.from("ANIM", "ascii")) || buffer.includes(Buffer.from("ANMF", "ascii"))) {
    return true;
  }
  return false;
}

/**
 * 检查疑似 SVG/HTML/XML 文本伪装。
 */
function looksLikeTextOrSvg(buffer: Buffer): boolean {
  const head = buffer.subarray(0, 256).toString("utf8").trimStart().toLowerCase();
  return (
    head.startsWith("<svg") ||
    head.startsWith("<?xml") ||
    head.startsWith("<!doctype") ||
    head.startsWith("<html") ||
    head.startsWith("gif87a") ||
    head.startsWith("gif89a")
  );
}

/**
 * 图片校验、去 EXIF 与重编码（并发受限，防压缩炸弹/假图/动图/SVG）。
 */
export async function processAndSanitizeImage(
  rawBuffer: Buffer,
  purpose: UploadPurpose,
  options: { maxBytes?: number } = {},
): Promise<ProcessedImageResult> {
  const maxBytes = options.maxBytes ?? MAX_UPLOAD_BYTES;
  if (!rawBuffer || rawBuffer.byteLength === 0) {
    throw new AppError("VALIDATION_ERROR", { message: "上传文件不能为空" });
  }
  if (rawBuffer.byteLength > maxBytes) {
    const maxMiB = (maxBytes / (1024 * 1024)).toFixed(maxBytes % (1024 * 1024) === 0 ? 0 : 1);
    throw new AppError("TOO_LARGE", {
      message: `单张图片大小不能超过 ${maxMiB} MiB`,
      details: { maxBytes },
    });
  }
  if (looksLikeTextOrSvg(rawBuffer)) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "仅支持 JPEG、PNG 或静态 WebP 图片，不支持 SVG、GIF 或文本文件",
    });
  }

  const detectedFormat = sniffImageFormat(rawBuffer);
  if (!detectedFormat) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "无法识别的图片格式，仅支持 JPEG、PNG 与静态 WebP",
    });
  }

  if (detectedFormat === "webp" && hasAnimatedWebpSignature(rawBuffer)) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "不支持动态 WebP 图片，请上传静态图片",
    });
  }

  if (activeImageJobs >= MAX_CONCURRENT_IMAGE_JOBS) {
    throw new AppError("RATE_LIMITED", {
      message: "当前图片处理请求较多，请稍后重试",
      retryAfter: 2,
    });
  }

  activeImageJobs += 1;
  try {
    let metadata: Metadata;
    try {
      metadata = await sharp(rawBuffer, {
        limitInputPixels: MAX_IMAGE_PIXELS,
        animated: true,
        sequentialRead: true,
        failOn: "error",
      }).metadata();
    } catch {
      throw new AppError("UNSUPPORTED_MEDIA", {
        message: "图片文件已损坏、伪造或超过安全像素限制",
      });
    }

    const fmt = metadata.format;
    if (fmt !== "jpeg" && fmt !== "png" && fmt !== "webp") {
      throw new AppError("UNSUPPORTED_MEDIA", {
        message: "仅支持 JPEG、PNG 与静态 WebP 图片",
      });
    }

    // 拒绝动图（多页 WebP 等）
    if ((metadata.pages && metadata.pages > 1) || (metadata.delay && metadata.delay.length > 1)) {
      throw new AppError("UNSUPPORTED_MEDIA", {
        message: "不支持动态图片，请上传静态图片",
      });
    }

    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (width <= 0 || height <= 0) {
      throw new AppError("UNSUPPORTED_MEDIA", { message: "图片尺寸异常" });
    }
    if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
      throw new AppError("VALIDATION_ERROR", {
        message: `图片单边像素不能超过 ${MAX_IMAGE_DIMENSION}`,
        details: { width, height, maxDimension: MAX_IMAGE_DIMENSION },
      });
    }
    if (width * height > MAX_IMAGE_PIXELS) {
      throw new AppError("VALIDATION_ERROR", {
        message: "图片总像素不能超过 20 MP",
        details: { pixels: width * height, maxPixels: MAX_IMAGE_PIXELS },
      });
    }

    if (purpose === "avatar") {
      // 头像重编码为 256x256 与 64x64 静态 WebP，默认不调用 withMetadata() 自动剥离 EXIF
      const [mainOut, smallOut] = await Promise.all([
        sharp(rawBuffer, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" })
          .rotate()
          .resize(AVATAR_PRIMARY_SIZE, AVATAR_PRIMARY_SIZE, { fit: "cover", position: "centre" })
          .webp({ quality: 86, effort: 4 })
          .toBuffer({ resolveWithObject: true }),
        sharp(rawBuffer, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" })
          .rotate()
          .resize(AVATAR_SMALL_SIZE, AVATAR_SMALL_SIZE, { fit: "cover", position: "centre" })
          .webp({ quality: 84, effort: 4 })
          .toBuffer({ resolveWithObject: true }),
      ]);

      return {
        primary: {
          buffer: mainOut.data,
          mime: "image/webp",
          ext: "webp",
          width: mainOut.info.width,
          height: mainOut.info.height,
          bytes: mainOut.data.byteLength,
          digest: crypto.createHash("sha256").update(mainOut.data).digest("hex"),
        },
        avatarSmall: {
          buffer: smallOut.data,
          mime: "image/webp",
          ext: "webp",
          width: smallOut.info.width,
          height: smallOut.info.height,
          bytes: smallOut.data.byteLength,
        },
        detectedFormat,
      };
    }

    // 帖子/评论/公告/品牌图：长边限制 2048px，不放大，彻底去 EXIF 重编码为静态 WebP
    const out = await sharp(rawBuffer, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" })
      .rotate()
      .resize({
        width: POST_IMAGE_MAX_EDGE,
        height: POST_IMAGE_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 85, effort: 4 })
      .toBuffer({ resolveWithObject: true });

    return {
      primary: {
        buffer: out.data,
        mime: "image/webp",
        ext: "webp",
        width: out.info.width,
        height: out.info.height,
        bytes: out.data.byteLength,
        digest: crypto.createHash("sha256").update(out.data).digest("hex"),
      },
      detectedFormat,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "图片解码失败，文件可能已损坏或包含不支持的特性",
      cause: err,
    });
  } finally {
    activeImageJobs = Math.max(0, activeImageJobs - 1);
  }
}
