export {
  signManifestBytes,
  verifySignedManifest,
  type ManifestErrorCode,
  type ManifestVerificationResult,
  type MigrationMode,
  type ReleaseManifest,
  type SignedReleaseEnvelope,
  type VerifyManifestPolicy,
} from "../../../updater/manifest";

export {
  HMAC_MAX_SKEW_SECONDS,
  NONCE_TTL_SECONDS,
  NonceStore,
  UPDATER_HEADERS,
  buildCanonicalSigningString,
  sha256Hex,
  signUpdaterRequest,
  verifyUpdaterRequest,
  type HmacVerifyResult,
} from "../../../updater/hmac";
