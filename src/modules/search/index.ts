export {
  SEARCH_PAGE_SIZE,
  SEARCH_QUERY_MIN_LEN,
  SEARCH_QUERY_MAX_LEN,
  MEILI_DEFAULT_TIMEOUT_MS,
  PG_SEARCH_STATEMENT_TIMEOUT_MS,
  DEFAULT_MEILI_INDEX_NAME,
  type MeiliTopicDocument,
  type SearchFilterInput,
  type SearchResultCategory,
  type SearchResultAuthor,
  type SearchResultTag,
  type SearchResultItem,
  type SearchEngine,
  type SearchTopicsResult,
  type MeiliSearchCandidateResponse,
  type MeiliSearchAdapter,
  type SearchServiceOptions,
} from "./types";

export {
  stripMarkdownToPlainText,
  escapeLikePattern,
  buildSafeSnippet,
  quoteMeiliFilterValue,
  sanitizeNumericIds,
  isPublicTopicStatus,
} from "./text";

export {
  MeiliTimeoutError,
  isMeiliCircuitOpen,
  recordMeiliSuccess,
  recordMeiliFailure,
  resetMeiliCircuitBreaker,
  getMeiliConfig,
  createMeiliClient,
  createHttpMeiliSearchAdapter,
  withHardTimeout,
  buildMeiliFilters,
  configureTopicIndex,
  upsertTopicDocument,
  deleteTopicFromIndex,
  reindexAllTopicsAtomic,
  type ReindexResult,
} from "./meili";

export {
  fetchVerifiedPublicTopicsByIds,
  searchTopicsInPg,
} from "./pg-fallback";

export { normalizeSearchQuery, searchTopics } from "./service";
