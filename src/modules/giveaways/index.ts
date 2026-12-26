export {
  buildEntryPolicyPreviews,
  countEffectiveGraphemes,
  countGraphemes,
  evaluateCommentAgainstPolicy,
  extractNaturalTextFromMarkdown,
  inspectPhraseMarkdown,
  normalizeComparisonText,
  validateEntryPolicyStrict,
  type EntryPolicyEvaluationResult,
  type EntryPolicyPreviewExample,
} from "./entry-policy";

export {
  ACTIVE_GIVEAWAY_STATES,
  UNFINISHED_HOST_STATES,
  checkHostEligibility,
  createGiveawayDraft,
  getActiveTopicGiveaway,
  getPublicGiveawayDetail,
  listPublicGiveaways,
  parseRulesSnapshot,
  respondTopicPermission,
  submitGiveaway,
  updateGiveawayDraft,
  validateGiveawaySchedule,
  type GiveawayRulesSnapshot,
  type HostEligibilityResult,
  type PublicGiveawayDetail,
} from "./service";

export {
  assertParticipantEligible,
  enterGiveawayByButton,
  generateTicketCode,
  getMyGiveawayParticipation,
  listAccountGiveaways,
  listPublicGiveawayResults,
  maskDisplayName,
  maskTicket,
  withdrawGiveawayEntry,
  type LockedGiveawayForEntry,
} from "./participation";

export {
  buildCommentActivityPhraseFlag,
  createIntentEventKey,
  finalizeCommentGiveawayEntry,
  onCommentEditedForGiveaway,
  prepareCommentGiveawayEntry,
  settlePendingCommentEntryOnPublish,
  type PreparedCommentGiveawayContext,
} from "./comment-entry-hook";
