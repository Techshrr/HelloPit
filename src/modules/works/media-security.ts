import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp, { type Metadata } from "sharp";
import { AppError } from "@/lib/http/errors";
import type { DbQueryable } from "@/modules/identity/session";
import {
  createWorkMediaScannerFromEnv,
  type WorkMediaScanResult,
  type WorkMediaScanner,
} from "./scanner";

export const MAX_WORK_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_WORK_MEDIA_PIXELS = 12_000_000; // 12 MP
export const MAX_WORK_MEDIA_PER_VERSION = 9;
export const MAX_WORK_MEDIA_VERSION_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_WORK_MEDIA_DERIVED_EDGE = 1920;

export type AllowedWorkImageFormat = "jpeg" | "png" | "webp";
export type WorkMediaFailureCategoryDb =
  | "replace_file"
  | "scanner_unavailable"
  | "awaiting_review"
  | "policy_rejected";

export type WorkMediaFailureUiCategory =
  | "replace_file"
  | "temporarily_unavailable"
  | "awaiting_review"
  | "policy_rejected";

export function mapFailureCategoryToUi(category: WorkMediaFailureCategoryDb | null): {
  category: WorkMediaFailureUiCategory | null;
  label: string | null;
} {
  switch (category) {
    case "replace_file":
      return { category: "replace_file", label: "需要更换文件" };
    case "scanner_unavailable":
      return { category: "temporarily_unavailable", label: "暂时无法检测" };
    case "awaiting_review":
      return { category: "awaiting_review", label: "等待人工复核" };
    case "policy_rejected":
      return { category: "policy_rejected", label: "策略拒绝或已停用" };
    default:
      return { category: null, label: null };
  }
}

const SAFE_WORK_MEDIA_KEY_RE = /^(quarantine|derived)\/\d{4}\/\d{2}\/[a-f0-9]{32}\.(jpg|png|webp|bin)$/;

export function assertSafeWorkMediaKey(key: string): string {
  if (!key || typeof key !== "string") {
    throw new AppError("VALIDATION_ERROR", { message: "无效的作品媒体对象键" });
  }
  if (key.includes("..") || key.includes("\\") || key.startsWith("/") || key.includes("\0")) {
    throw new AppError("VALIDATION_ERROR", { message: "作品媒体对象键包含非法路径字符" });
  }
  if (!SAFE_WORK_MEDIA_KEY_RE.test(key)) {
    throw new AppError("VALIDATION_ERROR", { message: "作品媒体对象键不符合安全格式" });
  }
  return key;
}

export function generateWorkMediaKey(
  bucket: "quarantine" | "derived",
  ext: "jpg" | "png" | "webp" | "bin",
  now: Date = new Date(),
): string {
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const rand = crypto.randomBytes(16).toString("hex");
  return `${bucket}/${year}/${month}/${rand}.${ext}`;
}

function assertPrivateStorageDirectory(dirPath: string, label: string): string {
  const resolved = path.resolve(dirPath);
  const publicDir = path.resolve(process.cwd(), "public");
  const regularUploadsDir = path.resolve(
    process.env.UPLOAD_DIR ?? path.join(process.cwd(), "data", "uploads"),
  );
  const isInside = (target: string, parent: string) =>
    target === parent || target.startsWith(`${parent}${path.sep}`);

  if (isInside(resolved, publicDir)) {
    throw new AppError("INTERNAL_ERROR", {
      message: `${label} 严禁配置在 public 静态目录下`,
    });
  }
  if (isInside(resolved, regularUploadsDir)) {
    throw new AppError("INTERNAL_ERROR", {
      message: `${label} 必须与常规论坛上传目录严格隔离`,
    });
  }
  return resolved;
}

export function resolveWorkQuarantineDir(overrideDir?: string): string {
  const base =
    overrideDir?.trim() ||
    process.env.WORK_QUARANTINE_DIR?.trim() ||
    path.join(process.cwd(), "data", "work-quarantine");
  return assertPrivateStorageDirectory(base, "作品隔离区（WORK_QUARANTINE_DIR）");
}

export function resolveWorkDerivedDir(overrideDir?: string): string {
  const base =
    overrideDir?.trim() ||
    process.env.WORK_DERIVED_DIR?.trim() ||
    path.join(process.cwd(), "data", "work-derived");
  return assertPrivateStorageDirectory(base, "作品派生图区（WORK_DERIVED_DIR）");
}

export interface WorkMediaStorage {
  putQuarantine(key: string, data: Buffer): Promise<void>;
  getQuarantine(key: string): Promise<Buffer | null>;
  deleteQuarantine(key: string): Promise<void>;
  putDerived(key: string, data: Buffer): Promise<void>;
  getDerived(key: string): Promise<Buffer | null>;
  deleteDerived(key: string): Promise<void>;
}

/**
 * 作品专用私有隔离与派生存储（原件与派生图分目录存放，绝不落入 public/ 或常规 uploads）。
 */
export class LocalWorkMediaStorage implements WorkMediaStorage {
  private readonly quarantineDir: string;
  private readonly derivedDir: string;

  constructor(options: { quarantineDir?: string; derivedDir?: string } = {}) {
    this.quarantineDir = resolveWorkQuarantineDir(options.quarantineDir);
    this.derivedDir = resolveWorkDerivedDir(options.derivedDir);
    if (this.quarantineDir === this.derivedDir) {
      throw new AppError("INTERNAL_ERROR", {
        message: "作品隔离区与派生图区必须使用独立目录",
      });
    }
  }

  private resolveSafePath(baseDir: string, key: string, expectedPrefix: "quarantine/" | "derived/"): string {
    const safeKey = assertSafeWorkMediaKey(key);
    if (!safeKey.startsWith(expectedPrefix)) {
      throw new AppError("FORBIDDEN", { message: "禁止跨区访问作品媒体对象" });
    }
    const resolved = path.resolve(baseDir, safeKey);
    const prefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
    if (!resolved.startsWith(prefix)) {
      throw new AppError("FORBIDDEN", { message: "禁止越界访问作品私有存储" });
    }
    return resolved;
  }

  private async writeFileAtomic(baseDir: string, targetPath: string, data: Buffer): Promise<void> {
    const dir = path.dirname(targetPath);
    await fs.mkdir(dir, { recursive: true });
    const realBase = await fs.realpath(baseDir).catch(() => baseDir);
    const realDir = await fs.realpath(dir);
    const realPrefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
    if (realDir !== realBase && !realDir.startsWith(realPrefix)) {
      throw new AppError("FORBIDDEN", { message: "作品私有存储目录符号链接越界" });
    }
    const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(8).toString("hex")}`;
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, targetPath);
  }

  private async readFileSafe(baseDir: string, targetPath: string): Promise<Buffer | null> {
    try {
      const realBase = await fs.realpath(baseDir);
      const realTarget = await fs.realpath(targetPath);
      const realPrefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
      if (!realTarget.startsWith(realPrefix)) {
        return null;
      }
      return await fs.readFile(realTarget);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw err;
    }
  }

  private async unlinkSafe(targetPath: string): Promise<void> {
    try {
      await fs.unlink(targetPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return;
      throw err;
    }
  }

  public async putQuarantine(key: string, data: Buffer): Promise<void> {
    const targetPath = this.resolveSafePath(this.quarantineDir, key, "quarantine/");
    await this.writeFileAtomic(this.quarantineDir, targetPath, data);
  }

  public async getQuarantine(key: string): Promise<Buffer | null> {
    const targetPath = this.resolveSafePath(this.quarantineDir, key, "quarantine/");
    return this.readFileSafe(this.quarantineDir, targetPath);
  }

  public async deleteQuarantine(key: string): Promise<void> {
    const targetPath = this.resolveSafePath(this.quarantineDir, key, "quarantine/");
    await this.unlinkSafe(targetPath);
  }

  public async putDerived(key: string, data: Buffer): Promise<void> {
    const targetPath = this.resolveSafePath(this.derivedDir, key, "derived/");
    await this.writeFileAtomic(this.derivedDir, targetPath, data);
  }

  public async getDerived(key: string): Promise<Buffer | null> {
    const targetPath = this.resolveSafePath(this.derivedDir, key, "derived/");
    return this.readFileSafe(this.derivedDir, targetPath);
  }

  public async deleteDerived(key: string): Promise<void> {
    const targetPath = this.resolveSafePath(this.derivedDir, key, "derived/");
    await this.unlinkSafe(targetPath);
  }
}

export function sniffStaticWorkImageFormat(buffer: Buffer): AllowedWorkImageFormat | null {
  if (!buffer || buffer.byteLength < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }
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
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

function hasAnimatedWebpFlags(buffer: Buffer): boolean {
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
  return (
    buffer.includes(Buffer.from("ANIM", "ascii")) ||
    buffer.includes(Buffer.from("ANMF", "ascii"))
  );
}

function looksLikeForbiddenPayload(buffer: Buffer): boolean {
  if (buffer.byteLength >= 4) {
    const ascii4 = buffer.subarray(0, 4).toString("ascii");
    // PDF (%PDF), ZIP/JAR/APK (PK\x03\x04), GIF (GIF8), WASM (\0asm), ELF (\x7fELF)
    if (
      ascii4 === "%PDF" ||
      ascii4 === "GIF8" ||
      (buffer[0] === 0x50 && buffer[1] === 0x4b) ||
      (buffer[0] === 0x00 && buffer[1] === 0x61 && buffer[2] === 0x73 && buffer[3] === 0x6d) ||
      (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46)
    ) {
      return true;
    }
  }
  const head = buffer.subarray(0, 256).toString("utf8").trimStart().toLowerCase();
  return (
    head.startsWith("<svg") ||
    head.startsWith("<?xml") ||
    head.startsWith("<!doctype") ||
    head.startsWith("<html") ||
    head.startsWith("<script")
  );
}

function mimeToFormat(mime: string): AllowedWorkImageFormat | null {
  const lowered = mime.trim().toLowerCase().split(";")[0] ?? "";
  if (lowered === "image/jpeg" || lowered === "image/jpg") return "jpeg";
  if (lowered === "image/png") return "png";
  if (lowered === "image/webp") return "webp";
  return null;
}

function extToFormat(filename: string): AllowedWorkImageFormat | null {
  const ext = path.extname(filename.trim().toLowerCase());
  if (ext === ".jpg" || ext === ".jpeg") return "jpeg";
  if (ext === ".png") return "png";
  if (ext === ".webp") return "webp";
  return null;
}

export interface WorkImagePrecheckResult {
  ok: true;
  format: AllowedWorkImageFormat;
  mime: "image/jpeg" | "image/png" | "image/webp";
  digest: string;
}

export interface WorkImagePrecheckFailure {
  ok: false;
  reason: string;
}

/**
 * 轻量魔数 + 声明 MIME + 扩展名三方一致性预检（拒绝 GIF/SVG/PDF/ZIP/HTML/动态 WebP/超体积）。
 */
export function precheckWorkMediaBuffer(params: {
  buffer: Buffer;
  declaredMime: string;
  originalFilename: string;
}): WorkImagePrecheckResult | WorkImagePrecheckFailure {
  const { buffer, declaredMime, originalFilename } = params;
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    return { ok: false, reason: "图片文件不能为空" };
  }
  if (buffer.byteLength > MAX_WORK_MEDIA_BYTES) {
    return { ok: false, reason: "单张作品图片大小不能超过 5 MiB" };
  }
  if (looksLikeForbiddenPayload(buffer)) {
    return { ok: false, reason: "仅允许静态 JPEG、PNG、WebP 图片，拒绝 SVG、GIF、PDF、压缩包或脚本" };
  }
  const sniffed = sniffStaticWorkImageFormat(buffer);
  if (!sniffed) {
    return { ok: false, reason: "无法识别的文件魔数，仅允许静态 JPEG、PNG、WebP" };
  }
  if (sniffed === "webp" && hasAnimatedWebpFlags(buffer)) {
    return { ok: false, reason: "不支持动态 WebP 图片，请上传静态图片" };
  }
  const declaredFmt = mimeToFormat(declaredMime);
  if (!declaredFmt || declaredFmt !== sniffed) {
    return { ok: false, reason: "声明的 MIME 类型与图片真实格式不一致" };
  }
  const extFmt = extToFormat(originalFilename);
  if (!extFmt || extFmt !== sniffed) {
    return { ok: false, reason: "文件扩展名与图片真实格式不一致" };
  }
  const mimeMap: Record<AllowedWorkImageFormat, "image/jpeg" | "image/png" | "image/webp"> = {
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
  };
  return {
    ok: true,
    format: sniffed,
    mime: mimeMap[sniffed],
    digest: crypto.createHash("sha256").update(buffer).digest("hex"),
  };
}

export interface SanitizedWorkImage {
  buffer: Buffer;
  ext: "png" | "webp";
  mime: "image/png" | "image/webp";
  width: number;
  height: number;
  bytes: number;
  digest: string;
}

/**
 * 限像素（<= 12 MP）静态图解码、剥离 EXIF/ICC 元数据并重编码为安全静态 PNG/WebP（长边 <= 1920），
 * 重编码后再次用魔数与 Sharp 复核输出字节。
 */
export async function reencodeStaticWorkImage(
  rawBuffer: Buffer,
  expectedFormat: AllowedWorkImageFormat,
): Promise<SanitizedWorkImage> {
  let meta: Metadata;
  try {
    meta = await sharp(rawBuffer, {
      limitInputPixels: MAX_WORK_MEDIA_PIXELS,
      animated: true,
      sequentialRead: true,
      failOn: "error",
    }).metadata();
  } catch {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "图片解码失败或像素总数超过 1200 万安全上限",
    });
  }

  if (meta.format !== expectedFormat) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "图片实际解码格式与预检结果不一致",
    });
  }

  if ((meta.pages !== undefined && meta.pages > 1) || (meta.delay && meta.delay.length > 1)) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "拒绝多帧动画图片，仅支持单帧静态图片",
    });
  }

  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width <= 0 || height <= 0 || width * height > MAX_WORK_MEDIA_PIXELS) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "图片分辨率异常或总像素超过 1200 万上限",
    });
  }

  // 默认不调用 withMetadata()，彻底剥离 EXIF / GPS / ICC / XMP / 注释等元数据
  const pipeline = sharp(rawBuffer, {
    limitInputPixels: MAX_WORK_MEDIA_PIXELS,
    pages: 1,
    animated: false,
    failOn: "error",
  })
    .rotate()
    .resize({
      width: MAX_WORK_MEDIA_DERIVED_EDGE,
      height: MAX_WORK_MEDIA_DERIVED_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    });

  const targetExt: "png" | "webp" = expectedFormat === "png" ? "png" : "webp";
  const output =
    targetExt === "png"
      ? await pipeline.png({ compressionLevel: 9 }).toBuffer({ resolveWithObject: true })
      : await pipeline.webp({ quality: 84, effort: 4 }).toBuffer({ resolveWithObject: true });

  // 二次校验派生字节魔数与解码属性
  const outSniff = sniffStaticWorkImageFormat(output.data);
  if (outSniff !== targetExt) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "派生图片格式复核未通过",
    });
  }
  const outMeta = await sharp(output.data, {
    limitInputPixels: MAX_WORK_MEDIA_PIXELS,
    animated: false,
    failOn: "error",
  }).metadata();

  if (
    outMeta.format !== targetExt ||
    (outMeta.pages !== undefined && outMeta.pages > 1) ||
    !outMeta.width ||
    !outMeta.height ||
    outMeta.width > MAX_WORK_MEDIA_DERIVED_EDGE ||
    outMeta.height > MAX_WORK_MEDIA_DERIVED_EDGE
  ) {
    throw new AppError("UNSUPPORTED_MEDIA", {
      message: "派生图片尺寸或帧数复核未通过",
    });
  }

  return {
    buffer: output.data,
    ext: targetExt,
    mime: targetExt === "png" ? "image/png" : "image/webp",
    width: outMeta.width,
    height: outMeta.height,
    bytes: output.data.byteLength,
    digest: crypto.createHash("sha256").update(output.data).digest("hex"),
  };
}

export interface ProcessQuarantinedWorkMediaResult {
  assetId: string;
  status:
    | "pending_review"
    | "infected"
    | "rejected_format"
    | "scan_unavailable"
    | "disabled"
    | "deleted";
  failureCategory: WorkMediaFailureCategoryDb | null;
  uiCategory: WorkMediaFailureUiCategory | null;
  failureReason: string | null;
  derivedKey: string | null;
  derivedDigest: string | null;
  derivedBytes: number | null;
  scanEngine: string | null;
  scanDbUpdatedAt: string | null;
  scannedAt: string | null;
  retryable: boolean;
  nextRetryAt: string | null;
}

function computeScanBackoffMs(retryCount: number): number {
  const baseMs = 60_000; // 1 分钟起步，指数退避，上限 60 分钟
  const factor = 2 ** Math.min(Math.max(0, retryCount), 6);
  return Math.min(60 * 60_000, baseMs * factor);
}

/**
 * 作品图片完整后台安全流水线：
 * 1. 读取隔离区原件 -> 计算 SHA-256 -> 检查 work_module_controls(scope='digest') 是否拉黑
 * 2. 轻量静态图预检（魔数/MIME/扩展名/禁止动图与危险类型）
 * 3. 真实扫描器第一遍查毒（rawBuffer）
 * 4. Sharp 限像素解码、去 EXIF/ICC 元数据、重编码为静态 PNG/WebP（<=1920）并复核派生格式
 * 5. 真实扫描器第二遍查毒（derivedBuffer）
 * 6. 仅两遍全部 clean 才写入 work-derived/，并将状态置为 pending_review（绝不自动置 ready，不暴露原件）
 */
export async function processQuarantinedWorkMedia(params: {
  db: DbQueryable;
  assetId: string;
  scanner?: WorkMediaScanner;
  storage?: WorkMediaStorage;
  now?: Date;
}): Promise<ProcessQuarantinedWorkMediaResult> {
  const now = params.now ?? new Date();
  const scanner = params.scanner ?? createWorkMediaScannerFromEnv();
  const storage = params.storage ?? new LocalWorkMediaStorage();

  const rowRes = await params.db.query<{
    id: string;
    original_filename: string;
    declared_mime: string;
    quarantine_key: string;
    digest: string;
    status: string;
    retry_count: number;
    blocked_digest: boolean;
  }>(
    `SELECT "id"::text, "original_filename", "declared_mime", "quarantine_key",
            "digest", "status", "retry_count", "blocked_digest"
     FROM "work_media_assets"
     WHERE "id" = $1`,
    [params.assetId],
  );
  const asset = rowRes.rows[0];
  if (!asset) {
    throw new AppError("NOT_FOUND", { message: "待检测的作品图片资产不存在" });
  }
  if (asset.status === "deleted") {
    return {
      assetId: asset.id,
      status: "deleted",
      failureCategory: null,
      uiCategory: null,
      failureReason: "资产已删除",
      derivedKey: null,
      derivedDigest: null,
      derivedBytes: null,
      scanEngine: null,
      scanDbUpdatedAt: null,
      scannedAt: null,
      retryable: false,
      nextRetryAt: null,
    };
  }

  // 标记进入 scanning
  await params.db.query(
    `UPDATE "work_media_assets"
     SET "status" = 'scanning', "updated_at" = $2
     WHERE "id" = $1`,
    [asset.id, now],
  );

  const rawBuffer = await storage.getQuarantine(asset.quarantine_key);
  if (!rawBuffer) {
    const reason = "隔离区原始文件缺失，请重新上传图片";
    await params.db.query(
      `UPDATE "work_media_assets"
       SET "status" = 'rejected_format',
           "failure_category" = 'replace_file',
           "failure_reason" = $2,
           "updated_at" = $3
       WHERE "id" = $1`,
      [asset.id, reason, now],
    );
    return {
      assetId: asset.id,
      status: "rejected_format",
      failureCategory: "replace_file",
      uiCategory: "replace_file",
      failureReason: reason,
      derivedKey: null,
      derivedDigest: null,
      derivedBytes: null,
      scanEngine: null,
      scanDbUpdatedAt: null,
      scannedAt: null,
      retryable: false,
      nextRetryAt: null,
    };
  }

  const computedDigest = crypto.createHash("sha256").update(rawBuffer).digest("hex");

  // 1) 检查摘要拉黑策略
  const digestBlockRes = await params.db.query<{ reason: string }>(
    `SELECT "reason"
     FROM "work_module_controls"
     WHERE "scope" = 'digest' AND "target_key" = $1 AND "enabled" = false
     LIMIT 1`,
    [computedDigest],
  );
  if (asset.blocked_digest || digestBlockRes.rows.length > 0) {
    const reason = digestBlockRes.rows[0]?.reason || "该图片摘要已被平台安全策略停用";
    await params.db.query(
      `UPDATE "work_media_assets"
       SET "digest" = $2,
           "blocked_digest" = true,
           "status" = 'disabled',
           "review_state" = 'disabled',
           "failure_category" = 'policy_rejected',
           "failure_reason" = $3,
           "updated_at" = $4
       WHERE "id" = $1`,
      [asset.id, computedDigest, reason, now],
    );
    return {
      assetId: asset.id,
      status: "disabled",
      failureCategory: "policy_rejected",
      uiCategory: "policy_rejected",
      failureReason: reason,
      derivedKey: null,
      derivedDigest: null,
      derivedBytes: null,
      scanEngine: null,
      scanDbUpdatedAt: null,
      scannedAt: null,
      retryable: false,
      nextRetryAt: null,
    };
  }

  // 2) 静态图片格式预检
  const precheck = precheckWorkMediaBuffer({
    buffer: rawBuffer,
    declaredMime: asset.declared_mime,
    originalFilename: asset.original_filename,
  });
  if (!precheck.ok) {
    await params.db.query(
      `UPDATE "work_media_assets"
       SET "digest" = $2,
           "status" = 'rejected_format',
           "failure_category" = 'replace_file',
           "failure_reason" = $3,
           "updated_at" = $4
       WHERE "id" = $1`,
      [asset.id, computedDigest, precheck.reason, now],
    );
    return {
      assetId: asset.id,
      status: "rejected_format",
      failureCategory: "replace_file",
      uiCategory: "replace_file",
      failureReason: precheck.reason,
      derivedKey: null,
      derivedDigest: null,
      derivedBytes: null,
      scanEngine: null,
      scanDbUpdatedAt: null,
      scannedAt: null,
      retryable: false,
      nextRetryAt: null,
    };
  }

  const handleScanNonClean = async (
    scanRes: WorkMediaScanResult,
    stage: "原件" | "派生副本",
  ): Promise<ProcessQuarantinedWorkMediaResult> => {
    if (scanRes.status === "infected") {
      const reason = `${stage}查毒命中已知威胁（${scanRes.rawDetail}），请更换安全图片`;
      await params.db.query(
        `UPDATE "work_media_assets"
         SET "digest" = $2,
             "detected_mime" = $3,
             "status" = 'infected',
             "scan_engine" = $4,
             "scan_db_updated_at" = $5,
             "scanned_at" = $6,
             "scan_result" = 'infected',
             "failure_category" = 'replace_file',
             "failure_reason" = $7,
             "updated_at" = $6
         WHERE "id" = $1`,
        [
          asset.id,
          computedDigest,
          precheck.mime,
          scanRes.engine,
          scanRes.signatureDbUpdatedAt,
          now,
          reason,
        ],
      );
      return {
        assetId: asset.id,
        status: "infected",
        failureCategory: "replace_file",
        uiCategory: "replace_file",
        failureReason: reason,
        derivedKey: null,
        derivedDigest: null,
        derivedBytes: null,
        scanEngine: scanRes.engine,
        scanDbUpdatedAt: scanRes.signatureDbUpdatedAt
          ? scanRes.signatureDbUpdatedAt.toISOString()
          : null,
        scannedAt: now.toISOString(),
        retryable: false,
        nextRetryAt: null,
      };
    }

    // db_stale / unavailable / error 全部失败关闭，不可放行
    const nextRetryCount = asset.retry_count + 1;
    const nextRetryAt = new Date(now.getTime() + computeScanBackoffMs(nextRetryCount));
    const reason =
      scanRes.status === "db_stale"
        ? `扫描器特征库已过期，已暂停放行（${scanRes.rawDetail}）`
        : `扫描服务暂时不可用（${scanRes.rawDetail}），已保持待检状态`;

    await params.db.query(
      `UPDATE "work_media_assets"
       SET "digest" = $2,
           "detected_mime" = $3,
           "status" = 'scan_unavailable',
           "scan_engine" = $4,
           "scan_db_updated_at" = $5,
           "scanned_at" = $6,
           "scan_result" = $7,
           "failure_category" = 'scanner_unavailable',
           "failure_reason" = $8,
           "retry_count" = $9,
           "next_retry_at" = $10,
           "updated_at" = $6
       WHERE "id" = $1`,
      [
        asset.id,
        computedDigest,
        precheck.mime,
        scanRes.engine,
        scanRes.signatureDbUpdatedAt,
        now,
        scanRes.status,
        reason,
        nextRetryCount,
        nextRetryAt,
      ],
    );
    return {
      assetId: asset.id,
      status: "scan_unavailable",
      failureCategory: "scanner_unavailable",
      uiCategory: "temporarily_unavailable",
      failureReason: reason,
      derivedKey: null,
      derivedDigest: null,
      derivedBytes: null,
      scanEngine: scanRes.engine,
      scanDbUpdatedAt: scanRes.signatureDbUpdatedAt
        ? scanRes.signatureDbUpdatedAt.toISOString()
        : null,
      scannedAt: now.toISOString(),
      retryable: true,
      nextRetryAt: nextRetryAt.toISOString(),
    };
  };

  // 3) 第一遍扫描原件
  const firstScan = await scanner.scan(rawBuffer);
  if (firstScan.status !== "clean") {
    return handleScanNonClean(firstScan, "原件");
  }

  // 4) 限像素解码、去元数据并重编码
  let sanitized: SanitizedWorkImage;
  try {
    sanitized = await reencodeStaticWorkImage(rawBuffer, precheck.format);
  } catch (err) {
    const reason =
      err instanceof AppError ? err.message : "图片解码或重编码失败，请更换静态图片";
    await params.db.query(
      `UPDATE "work_media_assets"
       SET "digest" = $2,
           "detected_mime" = $3,
           "status" = 'rejected_format',
           "scan_engine" = $4,
           "scan_db_updated_at" = $5,
           "scanned_at" = $6,
           "scan_result" = 'clean_raw_decode_failed',
           "failure_category" = 'replace_file',
           "failure_reason" = $7,
           "updated_at" = $6
       WHERE "id" = $1`,
      [
        asset.id,
        computedDigest,
        precheck.mime,
        firstScan.engine,
        firstScan.signatureDbUpdatedAt,
        now,
        reason,
      ],
    );
    return {
      assetId: asset.id,
      status: "rejected_format",
      failureCategory: "replace_file",
      uiCategory: "replace_file",
      failureReason: reason,
      derivedKey: null,
      derivedDigest: null,
      derivedBytes: null,
      scanEngine: firstScan.engine,
      scanDbUpdatedAt: firstScan.signatureDbUpdatedAt
        ? firstScan.signatureDbUpdatedAt.toISOString()
        : null,
      scannedAt: now.toISOString(),
      retryable: false,
      nextRetryAt: null,
    };
  }

  // 5) 第二遍扫描派生字节（未通过前绝不写入 derived 存储区）
  const secondScan = await scanner.scan(sanitized.buffer);
  if (secondScan.status !== "clean") {
    return handleScanNonClean(secondScan, "派生副本");
  }

  // 再次检查派生摘要是否命中拉黑策略
  const derivedDigestBlock = await params.db.query<{ reason: string }>(
    `SELECT "reason"
     FROM "work_module_controls"
     WHERE "scope" = 'digest' AND "target_key" = $1 AND "enabled" = false
     LIMIT 1`,
    [sanitized.digest],
  );
  if (derivedDigestBlock.rows.length > 0) {
    const reason = derivedDigestBlock.rows[0]?.reason || "派生图片摘要命中停用策略";
    await params.db.query(
      `UPDATE "work_media_assets"
       SET "digest" = $2,
           "derived_digest" = $3,
           "blocked_digest" = true,
           "status" = 'disabled',
           "review_state" = 'disabled',
           "failure_category" = 'policy_rejected',
           "failure_reason" = $4,
           "updated_at" = $5
       WHERE "id" = $1`,
      [asset.id, computedDigest, sanitized.digest, reason, now],
    );
    return {
      assetId: asset.id,
      status: "disabled",
      failureCategory: "policy_rejected",
      uiCategory: "policy_rejected",
      failureReason: reason,
      derivedKey: null,
      derivedDigest: sanitized.digest,
      derivedBytes: null,
      scanEngine: secondScan.engine,
      scanDbUpdatedAt: secondScan.signatureDbUpdatedAt
        ? secondScan.signatureDbUpdatedAt.toISOString()
        : null,
      scannedAt: now.toISOString(),
      retryable: false,
      nextRetryAt: null,
    };
  }

  // 6) 两遍均 clean，写入派生存储区并进入等待人工复核（pending_review）
  const derivedKey = generateWorkMediaKey("derived", sanitized.ext, now);
  await storage.putDerived(derivedKey, sanitized.buffer);

  await params.db.query(
    `UPDATE "work_media_assets"
     SET "digest" = $2,
         "detected_mime" = $3,
         "derived_key" = $4,
         "derived_bytes" = $5,
         "width" = $6,
         "height" = $7,
         "derived_digest" = $8,
         "status" = 'pending_review',
         "scan_engine" = $9,
         "scan_db_updated_at" = $10,
         "scanned_at" = $11,
         "scan_result" = 'clean',
         "failure_category" = 'awaiting_review',
         "failure_reason" = NULL,
         "next_retry_at" = NULL,
         "review_state" = 'pending',
         "updated_at" = $11
     WHERE "id" = $1`,
    [
      asset.id,
      computedDigest,
      sanitized.mime,
      derivedKey,
      String(sanitized.bytes),
      sanitized.width,
      sanitized.height,
      sanitized.digest,
      secondScan.engine,
      secondScan.signatureDbUpdatedAt,
      now,
    ],
  );

  return {
    assetId: asset.id,
    status: "pending_review",
    failureCategory: "awaiting_review",
    uiCategory: "awaiting_review",
    failureReason: null,
    derivedKey,
    derivedDigest: sanitized.digest,
    derivedBytes: sanitized.bytes,
    scanEngine: secondScan.engine,
    scanDbUpdatedAt: secondScan.signatureDbUpdatedAt
      ? secondScan.signatureDbUpdatedAt.toISOString()
      : null,
    scannedAt: now.toISOString(),
    retryable: false,
    nextRetryAt: null,
  };
}

/**
 * 强约束：审核员绝不能跳过技术检测直接放行图片资产。
 */
export function assertWorkMediaPassedTechnicalScan(asset: {
  id: string;
  status: string;
  scannedAt: Date | null;
  derivedKey: string | null;
  derivedDigest: string | null;
  scanResult: string | null;
  blockedDigest: boolean;
}): void {
  if (asset.blockedDigest) {
    throw new AppError("FORBIDDEN", {
      message: `作品图片 ${asset.id} 摘要已被停用，无法审核通过`,
    });
  }
  const allowedStatus = asset.status === "pending_review" || asset.status === "ready";
  if (
    !allowedStatus ||
    !asset.scannedAt ||
    !asset.derivedKey ||
    !asset.derivedDigest ||
    asset.scanResult !== "clean"
  ) {
    throw new AppError("VERSION_CONFLICT", {
      message: `作品图片 ${asset.id} 尚未通过完整安全检测与重编码，审核员不可跳过技术检测`,
      details: { assetId: asset.id, status: asset.status },
    });
  }
}
