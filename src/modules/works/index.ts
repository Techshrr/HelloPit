export {
  CONTROLLED_MODULES,
  CONTROLLED_MODULE_KEYS,
  computeColorKeepWcagSummary,
  computeWavePeakAmplitude,
  getControlledModule,
  getOfficialSamples,
  recomputeCommentExperience,
  validateControlledModuleManifest,
  type ControlledModuleDefinition,
  type ControlledModuleParamRange,
  type ExperienceKind,
  type ExperienceVersionContext,
  type RecomputedExperienceResult,
} from "./modules-registry";

export {
  validateInteractiveDemoGraph,
  validateInteractiveDemoManifest,
  type DemoMediaAssetOwnershipRecord,
  type ValidateDemoManifestOptions,
  type ValidatedInteractiveDemoResult,
} from "./demo-validator";

export {
  ClamdScannerAdapter,
  createWorkMediaScannerFromEnv,
  parseClamdVersionReply,
  type ClamdScannerConfig,
  type WorkMediaScanResult,
  type WorkMediaScanStatus,
  type WorkMediaScanner,
} from "./scanner";

export {
  BLOCKED_INSTALLER_EXTENSIONS,
  BLOCKED_WORK_SHORTENERS,
  EXTERNAL_REVERIFY_DAYS,
  EXTERNAL_SITE_WARNING_LABEL,
  UNVERIFIED_REPUTATION_LABEL,
  computeExternalExpiryDate,
  evaluateExternalWorkUrl,
  evaluateWorkExternalGuardPure,
  isExternalVerificationExpired,
  loadExternalGuardRulesFromDb,
  validateWorkExternalUrlStatic,
  type ExternalGuardRuleSnapshot,
  type WorkExternalGuardEvaluation,
  type WorkExternalGuardReasonCode,
  type WorkExternalUrlStaticCheckResult,
} from "./external-guard";

export {
  LocalWorkMediaStorage,
  MAX_WORK_MEDIA_BYTES,
  MAX_WORK_MEDIA_DERIVED_EDGE,
  MAX_WORK_MEDIA_PER_VERSION,
  MAX_WORK_MEDIA_PIXELS,
  MAX_WORK_MEDIA_VERSION_TOTAL_BYTES,
  assertSafeWorkMediaKey,
  assertWorkMediaPassedTechnicalScan,
  generateWorkMediaKey,
  mapFailureCategoryToUi,
  precheckWorkMediaBuffer,
  processQuarantinedWorkMedia,
  reencodeStaticWorkImage,
  resolveWorkDerivedDir,
  resolveWorkQuarantineDir,
  sniffStaticWorkImageFormat,
  type AllowedWorkImageFormat,
  type ProcessQuarantinedWorkMediaResult,
  type SanitizedWorkImage,
  type WorkImagePrecheckFailure,
  type WorkImagePrecheckResult,
  type WorkMediaFailureCategoryDb,
  type WorkMediaFailureUiCategory,
  type WorkMediaStorage,
} from "./media-security";

export {
  applyWorkEmergencyControl,
  buildWorkSecurityBadges,
  computeWorkAllowedActions,
  deleteUnusedWorkMediaAsset,
  evaluateWorkReviewPermission,
  getDisabledModuleKeys,
  getWorkDetail,
  getWorksFeatures,
  hasModeratorCategoryReviewScope,
  isModuleControlDisabled,
  listAdminWorksQueue,
  listPublicWorks,
  listWorkControlsSnapshot,
  patchWorkAdminState,
  readDerivedWorkMediaAsset,
  uploadWorkMediaToQuarantine,
  validateVersionMediaAssetsInTx,
  type AdminWorksQueueRow,
  type PublicWorkListItem,
  type WorkAllowedActions,
  type WorkDetailDto,
  type WorkReviewPermissionDecision,
  type WorkSecurityBadges,
  type WorkVersionDetailDto,
  type WorksFeaturesSnapshot,
} from "./service";

export {
  createWorkDraftForTopic,
  createWorkVersion,
  getWorkVersionRuntimeStatus,
  reviewWorkVersion,
  submitWorkVersion,
} from "./versions";

export {
  decideWorkFeedback,
  listWorkFeedbackTimelines,
  submitWorkVersionRetest,
  type WorkFeedbackAuthorState,
  type WorkFeedbackTimelineItem,
  type WorkRetestResult,
} from "./feedback";

export {
  listExperiencesForComments,
  validateAndInsertCommentExperience,
  type CommentExperienceView,
} from "./experience";
