export {
  LocalStorageAdapter,
  S3StorageAdapter,
  assertSafeObjectKey,
  createStorageAdapterFromEnv,
  deriveAvatarVariantKey,
  generateObjectKey,
  type S3StorageConfig,
  type StorageAdapter,
} from "./storage";

export {
  AVATAR_PRIMARY_SIZE,
  AVATAR_SMALL_SIZE,
  MAX_IMAGE_DIMENSION,
  MAX_IMAGE_PIXELS,
  MAX_UPLOAD_BYTES,
  POST_IMAGE_MAX_EDGE,
  processAndSanitizeImage,
  sniffImageFormat,
  type DetectedImageFormat,
  type ProcessedImageResult,
} from "./images";

export {
  ORPHAN_GRACE_HOURS,
  authorizeAndReadAsset,
  bindAssetLinks,
  cleanupOrphanAssets,
  uploadImageAsset,
  type AuthorizedAssetBinary,
  type OrphanCleanupResult,
  type UploadImageAssetInput,
} from "./service";
