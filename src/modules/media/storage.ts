import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { AppError } from "@/lib/http/errors";

export interface StorageAdapter {
  readonly driver: "local" | "s3";
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

const SAFE_OBJECT_KEY_RE = /^[a-z0-9][a-z0-9/_-]{0,220}\.(webp|png|jpg)$/;

/**
 * 校验对象键：严格防路径穿越、绝对路径、反斜线与控制字符。
 */
export function assertSafeObjectKey(key: string): string {
  if (!key || typeof key !== "string") {
    throw new AppError("VALIDATION_ERROR", { message: "无效的文件对象键" });
  }
  if (key.includes("..") || key.includes("\\") || key.startsWith("/") || key.includes("\0")) {
    throw new AppError("VALIDATION_ERROR", { message: "文件对象键包含非法路径字符" });
  }
  if (!SAFE_OBJECT_KEY_RE.test(key)) {
    throw new AppError("VALIDATION_ERROR", { message: "文件对象键格式不符合规范" });
  }
  return key;
}

/**
 * 生成不可预测随机对象键（按年月分目录，避免单一目录文件过多）。
 */
export function generateObjectKey(
  prefix: "uploads" | "avatars" | "brand",
  ext: "webp" | "png" | "jpg" = "webp",
  now: Date = new Date(),
): string {
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const rand = crypto.randomBytes(16).toString("hex");
  return `${prefix}/${year}/${month}/${rand}.${ext}`;
}

export function deriveAvatarVariantKey(primaryKey: string, size: 64 | 256): string {
  const safe = assertSafeObjectKey(primaryKey);
  if (size === 256) return safe;
  return safe.replace(/\.(webp|png|jpg)$/, `_64.$1`);
}

export class LocalStorageAdapter implements StorageAdapter {
  public readonly driver = "local" as const;
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = path.resolve(baseDir ?? process.env.UPLOAD_DIR ?? path.join(process.cwd(), "data", "uploads"));
  }

  public getBaseDir(): string {
    return this.baseDir;
  }

  private resolveSafePath(key: string): string {
    const safeKey = assertSafeObjectKey(key);
    const resolved = path.resolve(this.baseDir, safeKey);
    const prefix = this.baseDir.endsWith(path.sep) ? this.baseDir : `${this.baseDir}${path.sep}`;
    if (!resolved.startsWith(prefix)) {
      throw new AppError("FORBIDDEN", { message: "禁止越界访问存储路径" });
    }
    return resolved;
  }

  public async put(key: string, data: Buffer, contentType: string): Promise<void> {
    void contentType;
    const targetPath = this.resolveSafePath(key);
    const dir = path.dirname(targetPath);
    await fs.mkdir(dir, { recursive: true });
    // 检查目录真实路径，防符号链接逃逸
    const realBase = await fs.realpath(this.baseDir).catch(() => this.baseDir);
    const realDir = await fs.realpath(dir);
    const realPrefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
    if (realDir !== realBase && !realDir.startsWith(realPrefix)) {
      throw new AppError("FORBIDDEN", { message: "存储目录符号链接越界" });
    }
    const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(8).toString("hex")}`;
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, targetPath);
  }

  public async get(key: string): Promise<Buffer | null> {
    const targetPath = this.resolveSafePath(key);
    try {
      const realBase = await fs.realpath(this.baseDir);
      const realTarget = await fs.realpath(targetPath);
      const realPrefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
      if (!realTarget.startsWith(realPrefix)) {
        return null;
      }
      return await fs.readFile(realTarget);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return null;
      }
      throw err;
    }
  }

  public async delete(key: string): Promise<void> {
    const targetPath = this.resolveSafePath(key);
    try {
      await fs.unlink(targetPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") return;
      throw err;
    }
  }
}

export interface S3StorageConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

/**
 * 私有桶 S3/R2 适配器（不设置任何 public ACL）。
 */
export class S3StorageAdapter implements StorageAdapter {
  public readonly driver = "s3" as const;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3StorageConfig, injectedClient?: S3Client) {
    this.bucket = config.bucket;
    this.client =
      injectedClient ??
      new S3Client({
        region: config.region,
        endpoint: config.endpoint,
        forcePathStyle: config.forcePathStyle ?? Boolean(config.endpoint),
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
      });
  }

  public async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const safeKey = assertSafeObjectKey(key);
    // 私有桶：严禁传递 public-read 等公共 ACL
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Body: data,
        ContentType: contentType,
        CacheControl: "private, no-store",
      }),
    );
  }

  public async get(key: string): Promise<Buffer | null> {
    const safeKey = assertSafeObjectKey(key);
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: safeKey,
        }),
      );
      if (!res.Body) return null;
      const bytes = await res.Body.transformToByteArray();
      return Buffer.from(bytes);
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e.name === "NoSuchKey" || e.name === "NotFound" || e.$metadata?.httpStatusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  public async delete(key: string): Promise<void> {
    const safeKey = assertSafeObjectKey(key);
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
      }),
    );
  }
}

export function createStorageAdapterFromEnv(): StorageAdapter {
  const driver = (process.env.STORAGE_DRIVER ?? "local").trim().toLowerCase();
  if (driver === "s3") {
    const region = process.env.S3_REGION?.trim() ?? "";
    const bucket = process.env.S3_BUCKET?.trim() ?? "";
    const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim() ?? "";
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim() ?? "";
    const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
    if (!region || !bucket || !accessKeyId || !secretAccessKey) {
      throw new AppError("DEPENDENCY_UNAVAILABLE", {
        message: "S3 存储配置不完整",
      });
    }
    return new S3StorageAdapter({
      endpoint,
      region,
      bucket,
      accessKeyId,
      secretAccessKey,
    });
  }
  return new LocalStorageAdapter();
}
