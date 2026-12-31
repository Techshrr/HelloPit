export {
  MAX_OUTBOUND_URL_BYTES,
  classifyOutbound,
  matchesDomainRuleHost,
  normalizeRuleHost,
  type ClassifyOutboundOptions,
  type DomainRuleAction,
  type DomainRuleEntry,
  type OutboundClassification,
  type OutboundDecision,
} from "./classify";

export {
  OUTBOUND_CSP,
  OUTBOUND_SECURITY_HEADERS,
  applyOutboundSecurityHeaders,
} from "./headers";

export {
  createDomainRule,
  getCurrentPolicyRevision,
  getLinkStats,
  inspectOutboundForAdmin,
  listActiveDomainRules,
  listDomainRuleHistory,
  listDomainRulesForAdmin,
  listLinkReports,
  recordLinkTotal,
  revertDomainRule,
  updateDomainRule,
  type DomainRuleRecord,
} from "./rules";

export {
  LEGACY_REF_TTL_MS,
  OUTBOUND_CHALLENGE_TTL_MS,
  WORK_OUTBOUND_NOTICE,
  confirmOutboundContinue,
  createTemporaryOutboundRef,
  ensureWorkVersionOutboundRef,
  issueOutboundChallenge,
  parseLegacyJumpQuery,
  reportOutboundLink,
  resolveOutboundRefForPage,
  type OutboundContinueFailure,
  type OutboundContinueOutcome,
  type OutboundPageViewModel,
} from "./service";
