import { z } from "zod";
import {
  AdminWorkControlRequestSchema,
  AdminWorkReviewRequestSchema,
  CreateWorkVersionRequestSchema,
  SubmitWorkVersionRequestSchema,
  TopicReadStateRequestSchema,
  WorkFeedbackRequestSchema,
  WorkRetestRequestSchema,
  WorksListQuerySchema,
} from "./works";
import {
  type AccessLevel,
  BatchSchema,
  DoneSchema,
  EmptyObjectSchema,
  type HttpMethod,
  IdParamSchema,
  JobSchema,
  PageNumberSchema,
  PreviewSchema,
  QueuedSchema,
  SafeRecordValueSchema,
  WriteSchema,
  pageSchema,
  recordSchema,
} from "./common";
import {
  AuthChallengeRequestSchema,
  ChallengeSchema,
  ChangeEmailRequestSchema,
  ChangePasswordRequestSchema,
  CompleteSignupRequestSchema,
  ConfirmEmailChangeRequestSchema,
  ContextSchema,
  EnrollmentSchema,
  FlowSchema,
  ForgotPasswordRequestSchema,
  GoogleOneTapRequestSchema,
  InstallClaimRequestSchema,
  InstallEnrollRequestSchema,
  LinkIdentityRequestSchema,
  LoginRequestSchema,
  MfaConfirmRequestSchema,
  MfaRecoveryCodesRequestSchema,
  MfaRotateEnrollmentSchema,
  MfaRotateReceiptSchema,
  OAuthCallbackQuerySchema,
  OAuthStartParamsSchema,
  OAuthStartRequestSchema,
  PendingEmailRequestSchema,
  ReauthRequestSchema,
  ReceiptSchema,
  RedirectSchema,
  RegisterRequestSchema,
  ResetPasswordRequestSchema,
  SessionItemSchema,
  SessionsQuerySchema,
  VerifyEmailRequestSchema,
  ViewerSchema,
} from "./auth";
import {
  AccountPostsQuerySchema,
  CancelDeleteAccountRequestSchema,
  CreateMyInviteRequestSchema,
  DeleteAccountRequestSchema,
  DocumentSchema,
  InviteSchema,
  LegalConsentRequestSchema,
  LegalParamsSchema,
  LegalQuerySchema,
  MailUnsubscribeRequestSchema,
  NotificationItemSchema,
  NotificationsQuerySchema,
  ProfileSchema,
  ReadNotificationsRequestSchema,
  UpdateBlocksRequestSchema,
  UpdateFollowingRequestSchema,
  UpdatePreferencesRequestSchema,
  UpdateProfileRequestSchema,
  UserProfileParamsSchema,
  UserProfileQuerySchema,
  ValidateInviteRequestSchema,
  WaitlistRequestSchema,
} from "./account";
import {
  AcceptAnswerRequestSchema,
  AssetSchema,
  CategorySummarySchema,
  CommentPageItemSchema,
  CommentSchema,
  CreateAppealRequestSchema,
  CreateAwardTipRequestSchema,
  CreateCommentRequestSchema,
  CreateReportRequestSchema,
  CreateTopicRequestSchema,
  DraftContextParamsSchema,
  HealthSchema,
  PreviewRequestSchema,
  ProposeTagRequestSchema,
  PutBookmarkRequestSchema,
  PutReactionRequestSchema,
  ReplyWriteSchema,
  SaveDraftRequestSchema,
  SearchQuerySchema,
  SearchResultItemSchema,
  TagSuggestQuerySchema,
  TagSummarySchema,
  TopicCommentsQuerySchema,
  TopicListItemSchema,
  TopicSchema,
  TopicsListQuerySchema,
  UpdateCommentRequestSchema,
  UpdateTopicRequestSchema,
  UploadAssetMetaSchema,
} from "./forum";
import {
  AdminAppealsQuerySchema,
  AdminAuditQuerySchema,
  AdminCaseDecisionRequestSchema,
  AdminCreateAnnouncementRequestSchema,
  AdminCreateBadgeRequestSchema,
  AdminCreateCategoryRequestSchema,
  AdminCreateInvitesRequestSchema,
  AdminCreateLegalDraftRequestSchema,
  AdminCreateTagRequestSchema,
  AdminEntityListQuerySchema,
  AdminInviteTreeQuerySchema,
  AdminInvitesQuerySchema,
  AdminJobsQuerySchema,
  AdminLegalQuerySchema,
  AdminMailLogsQuerySchema,
  AdminMailPreviewRequestSchema,
  AdminMailRetryRequestSchema,
  AdminMergeTagsRequestSchema,
  AdminModerationActionRequestSchema,
  AdminModerationQueueQuerySchema,
  AdminMoveCategoryRequestSchema,
  AdminPrivacyActionRequestSchema,
  AdminPrivacyQuerySchema,
  AdminPublishLegalRequestSchema,
  AdminResolveAppealRequestSchema,
  AdminRetryJobRequestSchema,
  AdminUpdateAnnouncementRequestSchema,
  AdminUpdateBadgeRequestSchema,
  AdminUpdateCategoryRequestSchema,
  AdminUpdateTagRequestSchema,
  AdminUpgradeReleaseRequestSchema,
  AdminUpgradeStreamQuerySchema,
  AdminUserActionRequestSchema,
  AdminUserBadgeRequestSchema,
  AdminUserRoleRequestSchema,
  AdminUsersSearchRequestSchema,
  AdminWaitlistDecisionRequestSchema,
  AdminWaitlistQuerySchema,
  AuditLogRowSchema,
  IntegrationServiceParamsSchema,
} from "./console";
import {
  AdjustGrowthRequestSchema,
  AttendanceSchema,
  CalendarSchema,
  CheckInCalendarQuerySchema,
  CreateAdminTaskRequestSchema,
  GrowthHistoryQuerySchema,
  GrowthSchema,
  GrowthVisibilityRequestSchema,
  PublicLevelRuleRowSchema,
  PublicRankingRowSchema,
  RankSchema,
  RankingsMeQuerySchema,
  RankingsQuerySchema,
  RebuildRankingRequestSchema,
  RepairCheckInRequestSchema,
  TaskItemSchema,
  TaskResultSchema,
  TasksQuerySchema,
  ToggleRankingRequestSchema,
  UpdateAdminTaskRequestSchema,
  UpdateGrowthRulesRequestSchema,
} from "./growth";
import {
  AccountGiveawaysQuerySchema,
  AddGiveawayStockRequestSchema,
  AwardSchema,
  ClaimAwardRequestSchema,
  DeclineAwardRequestSchema,
  DeliverAwardRequestSchema,
  EnterGiveawayRequestSchema,
  EntrySchema,
  GiveawaySchema,
  GiveawayWriteRequestSchema,
  GiveawaysListQuerySchema,
  PublicGiveawayResultRowSchema,
  ReviewGiveawayRequestSchema,
  SecretSchema,
} from "./giveaways";
import {
  AdminLinksQuerySchema,
  CreateDomainRuleRequestSchema,
  DomainRuleRowSchema,
  InspectOutboundRequestSchema,
  LinkReportsQuerySchema,
  LinkStatsQuerySchema,
  LinkStatsRowSchema,
  OutboundRefParamsSchema,
  ReportOutboundRequestSchema,
  RevertDomainRuleRequestSchema,
  UpdateDomainRuleRequestSchema,
  VerdictSchema,
} from "./outbound";
import {
  AccountTopicRequestsQuerySchema,
  ActionsSchema,
  AdminModeratorsQuerySchema,
  AssignModeratorRequestSchema,
  CaseLocalActionRequestSchema,
  CreateTopicRequestBodySchema,
  CreateTopicUpdateRequestSchema,
  ModeratorWorkbenchQuerySchema,
  ParticipationSchema,
  PublicModeratorRowSchema,
  RecommendCommentRequestSchema,
  ResolveTopicRequestBodySchema,
  RespondModerationRequestSchema,
  ReviewGiveawayEntryRequestSchema,
  TopicPermissionRespondRequestSchema,
  TransferCaseRequestSchema,
  UpdateModeratorRequestSchema,
} from "./roles";
import {
  GetSettingsQuerySchema,
  IntegrationStatusSchema,
  SettingsRevisionRecordSchema,
  UpdateIntegrationRequestSchema,
  UpdateSettingsRequestSchema,
} from "./settings";

export type ContractTag =
  | "auth"
  | "account"
  | "forum"
  | "console"
  | "growth"
  | "giveaways"
  | "outbound"
  | "moderators"
  | "topic_author"
  | "comment_draw"
  | "works";

export type ResponseFormat =
  | "json"
  | "redirect"
  | "image"
  | "markdown"
  | "stream"
  | "file";

export interface ContractEntry {
  operationId: string;
  method: HttpMethod;
  path: string;
  tag: ContractTag;
  permission: AccessLevel;
  summary: string;
  requiresCsrf: boolean;
  requiresIdempotency: boolean;
  requiresIfMatch: boolean;
  responseFormat: ResponseFormat;
  responseSchemaName: string;
  paramsSchema?: z.ZodType;
  querySchema?: z.ZodType;
  requestSchema?: z.ZodType;
  responseSchema?: z.ZodType;
}

const PageQuerySchema = z.strictObject({
  page: PageNumberSchema.optional(),
});

const GenericRecordSchema = recordSchema(z.record(z.string().max(64), SafeRecordValueSchema));
const GenericPageSchema = pageSchema(GenericRecordSchema);
const SessionsPageSchema = pageSchema(SessionItemSchema);
const NotificationsPageSchema = pageSchema(NotificationItemSchema);
const InvitesPageSchema = pageSchema(InviteSchema);
const AuditPageSchema = pageSchema(AuditLogRowSchema);
const TasksPageSchema = pageSchema(TaskItemSchema);
const GiveawayResultsPageSchema = pageSchema(PublicGiveawayResultRowSchema);
const DomainRulesPageSchema = pageSchema(DomainRuleRowSchema);
const LinkStatsPageSchema = pageSchema(LinkStatsRowSchema);
const ModeratorsPageSchema = pageSchema(PublicModeratorRowSchema);
const CategoriesPageSchema = pageSchema(CategorySummarySchema);
const TagsPageSchema = pageSchema(TagSummarySchema);
const TopicsPageSchema = pageSchema(TopicListItemSchema);
const CommentsPageSchema = pageSchema(CommentPageItemSchema);
const SearchPageSchema = pageSchema(SearchResultItemSchema);
const RankingsPageSchema = pageSchema(PublicRankingRowSchema);
const GrowthLevelsPageSchema = pageSchema(PublicLevelRuleRowSchema);
const GiveawaysPageSchema = pageSchema(GiveawaySchema);

const SettingsRecordResponseSchema = SettingsRevisionRecordSchema;
const IntegrationRecordResponseSchema = IntegrationStatusSchema;

const RAW_ENTRIES: ContractEntry[] = [
  // ================= auth (30) =================
  { operationId: "get_auth_context", method: "GET", path: "/auth/context", tag: "auth", permission: "G", summary: "获取同源挑战及公开方式", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Context", responseSchema: ContextSchema },
  { operationId: "post_install_enroll", method: "POST", path: "/install/enroll", tag: "auth", permission: "G", summary: "初始化二步配对", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Enrollment", requestSchema: InstallEnrollRequestSchema, responseSchema: EnrollmentSchema },
  { operationId: "post_install_claim", method: "POST", path: "/install/claim", tag: "auth", permission: "G", summary: "初始化所有者并一次交付恢复码", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Receipt", requestSchema: InstallClaimRequestSchema, responseSchema: ReceiptSchema },
  { operationId: "post_auth_register", method: "POST", path: "/auth/register", tag: "auth", permission: "G", summary: "申请邮箱验证", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Queued", requestSchema: RegisterRequestSchema, responseSchema: QueuedSchema },
  { operationId: "post_auth_verify_email", method: "POST", path: "/auth/verify-email", tag: "auth", permission: "G", summary: "确认注册或候补邮箱", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Flow", requestSchema: VerifyEmailRequestSchema, responseSchema: FlowSchema },
  { operationId: "post_auth_login", method: "POST", path: "/auth/login", tag: "auth", permission: "G", summary: "密码登录", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Flow", requestSchema: LoginRequestSchema, responseSchema: FlowSchema },
  { operationId: "post_auth_logout", method: "POST", path: "/auth/logout", tag: "auth", permission: "U", summary: "退出当前设备", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: EmptyObjectSchema, responseSchema: DoneSchema },
  { operationId: "get_auth_me", method: "GET", path: "/auth/me", tag: "auth", permission: "G", summary: "读取当前身份", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Viewer", responseSchema: ViewerSchema },
  { operationId: "post_auth_reauth", method: "POST", path: "/auth/reauth", tag: "auth", permission: "U", summary: "近期认证", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Flow", requestSchema: ReauthRequestSchema, responseSchema: FlowSchema },
  { operationId: "post_auth_challenge", method: "POST", path: "/auth/challenge", tag: "auth", permission: "G", summary: "完成二步", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Flow", requestSchema: AuthChallengeRequestSchema, responseSchema: FlowSchema },
  { operationId: "post_auth_oauth_provider", method: "POST", path: "/auth/oauth/{provider}", tag: "auth", permission: "G", summary: "发起第三方授权", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Redirect", paramsSchema: OAuthStartParamsSchema, requestSchema: OAuthStartRequestSchema, responseSchema: RedirectSchema },
  { operationId: "get_auth_oauth_provider_callback", method: "GET", path: "/auth/oauth/{provider}/callback", tag: "auth", permission: "G", summary: "消费一次性回调", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "redirect", responseSchemaName: "Location", paramsSchema: OAuthStartParamsSchema, querySchema: OAuthCallbackQuerySchema },
  { operationId: "post_auth_google_challenge", method: "POST", path: "/auth/google/challenge", tag: "auth", permission: "G", summary: "请求OneTap随机挑战", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Challenge", requestSchema: EmptyObjectSchema, responseSchema: ChallengeSchema },
  { operationId: "post_auth_google_onetap", method: "POST", path: "/auth/google/onetap", tag: "auth", permission: "G", summary: "校验Google凭据", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Flow", requestSchema: GoogleOneTapRequestSchema, responseSchema: FlowSchema },
  { operationId: "post_auth_pending_email", method: "POST", path: "/auth/pending/email", tag: "auth", permission: "G", summary: "补充并验证邮箱", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Queued", requestSchema: PendingEmailRequestSchema, responseSchema: QueuedSchema },
  { operationId: "post_auth_complete_signup", method: "POST", path: "/auth/complete-signup", tag: "auth", permission: "G", summary: "统一建号", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Flow", requestSchema: CompleteSignupRequestSchema, responseSchema: FlowSchema },
  { operationId: "post_auth_password_forgot", method: "POST", path: "/auth/password/forgot", tag: "auth", permission: "G", summary: "请求恢复", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Queued", requestSchema: ForgotPasswordRequestSchema, responseSchema: QueuedSchema },
  { operationId: "post_auth_password_reset", method: "POST", path: "/auth/password/reset", tag: "auth", permission: "G", summary: "重置并撤销会话", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: ResetPasswordRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_auth_password_change", method: "POST", path: "/auth/password/change", tag: "auth", permission: "R", summary: "设置或更改密码", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: ChangePasswordRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_auth_password_setup", method: "POST", path: "/auth/password/setup", tag: "auth", permission: "R", summary: "请求首次设密确认", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Queued", requestSchema: EmptyObjectSchema, responseSchema: QueuedSchema },
  { operationId: "post_auth_email_change", method: "POST", path: "/auth/email/change", tag: "auth", permission: "R", summary: "请求换邮", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Queued", requestSchema: ChangeEmailRequestSchema, responseSchema: QueuedSchema },
  { operationId: "post_auth_email_confirm", method: "POST", path: "/auth/email/confirm", tag: "auth", permission: "G", summary: "新邮箱确认", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: ConfirmEmailChangeRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_auth_link", method: "POST", path: "/auth/link", tag: "auth", permission: "R", summary: "确认绑定", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: LinkIdentityRequestSchema, responseSchema: DoneSchema },
  { operationId: "delete_auth_identities_provider", method: "DELETE", path: "/auth/identities/{provider}", tag: "auth", permission: "R", summary: "移除绑定", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: OAuthStartParamsSchema, responseSchema: DoneSchema },
  { operationId: "post_auth_mfa_enroll", method: "POST", path: "/auth/mfa/enroll", tag: "auth", permission: "R", summary: "取得一次性配对资料", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Enrollment", requestSchema: EmptyObjectSchema, responseSchema: EnrollmentSchema },
  { operationId: "post_auth_mfa_confirm", method: "POST", path: "/auth/mfa/confirm", tag: "auth", permission: "R", summary: "确认并发恢复码", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Receipt", requestSchema: MfaConfirmRequestSchema, responseSchema: ReceiptSchema },
  { operationId: "post_auth_mfa_rotate", method: "POST", path: "/auth/mfa/rotate", tag: "auth", permission: "R", summary: "发起二步验证无缝重绑", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Enrollment", requestSchema: EmptyObjectSchema, responseSchema: MfaRotateEnrollmentSchema },
  { operationId: "post_auth_mfa_rotate_confirm", method: "POST", path: "/auth/mfa/rotate/confirm", tag: "auth", permission: "R", summary: "确认二步验证无缝重绑并发新恢复码", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Receipt", requestSchema: MfaConfirmRequestSchema, responseSchema: MfaRotateReceiptSchema },
  { operationId: "post_auth_mfa_recovery_codes", method: "POST", path: "/auth/mfa/recovery-codes", tag: "auth", permission: "R", summary: "重新生成单次恢复码", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Receipt", requestSchema: MfaRecoveryCodesRequestSchema, responseSchema: ReceiptSchema },
  { operationId: "delete_auth_mfa", method: "DELETE", path: "/auth/mfa", tag: "auth", permission: "R", summary: "关闭非强制二步", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", responseSchema: DoneSchema },
  { operationId: "get_account_sessions", method: "GET", path: "/account/sessions", tag: "auth", permission: "U", summary: "设备列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: SessionsQuerySchema, responseSchema: SessionsPageSchema },
  { operationId: "delete_account_sessions_id", method: "DELETE", path: "/account/sessions/{id}", tag: "auth", permission: "U", summary: "撤销本人设备", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, responseSchema: DoneSchema },
  { operationId: "post_account_sessions_revoke_all", method: "POST", path: "/account/sessions/revoke-all", tag: "auth", permission: "R", summary: "全端撤销", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: EmptyObjectSchema, responseSchema: DoneSchema },

  // ================= account (25) =================
  { operationId: "get_users_username", method: "GET", path: "/users/{username}", tag: "account", permission: "G", summary: "公开空间", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Profile", paramsSchema: UserProfileParamsSchema, querySchema: UserProfileQuerySchema, responseSchema: ProfileSchema },
  { operationId: "get_account_profile", method: "GET", path: "/account/profile", tag: "account", permission: "U", summary: "本人资料", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Profile", responseSchema: ProfileSchema },
  { operationId: "patch_account_profile", method: "PATCH", path: "/account/profile", tag: "account", permission: "U", summary: "更新资料或邮件偏好", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Profile", requestSchema: UpdateProfileRequestSchema, responseSchema: ProfileSchema },
  { operationId: "get_account_posts", method: "GET", path: "/account/posts", tag: "account", permission: "U", summary: "本人稿件", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AccountPostsQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_account_bookmarks", method: "GET", path: "/account/bookmarks", tag: "account", permission: "U", summary: "收藏列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: PageQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_account_following", method: "GET", path: "/account/following", tag: "account", permission: "U", summary: "关注列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: PageQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "put_account_following", method: "PUT", path: "/account/following", tag: "account", permission: "U", summary: "更新关注", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: UpdateFollowingRequestSchema, responseSchema: DoneSchema },
  { operationId: "put_account_blocks", method: "PUT", path: "/account/blocks", tag: "account", permission: "U", summary: "更新屏蔽", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: UpdateBlocksRequestSchema, responseSchema: DoneSchema },
  { operationId: "get_notifications", method: "GET", path: "/notifications", tag: "account", permission: "U", summary: "消息列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: NotificationsQuerySchema, responseSchema: NotificationsPageSchema },
  { operationId: "post_notifications_read", method: "POST", path: "/notifications/read", tag: "account", permission: "U", summary: "批量标读", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: ReadNotificationsRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_mail_unsubscribe", method: "POST", path: "/mail/unsubscribe", tag: "account", permission: "G", summary: "退订可选分类", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: MailUnsubscribeRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_account_export", method: "POST", path: "/account/export", tag: "account", permission: "R", summary: "开始导出", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", requestSchema: EmptyObjectSchema, responseSchema: JobSchema },
  { operationId: "post_account_delete", method: "POST", path: "/account/delete", tag: "account", permission: "R", summary: "请求注销", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", requestSchema: DeleteAccountRequestSchema, responseSchema: JobSchema },
  { operationId: "post_account_cancel_delete", method: "POST", path: "/account/cancel-delete", tag: "account", permission: "G", summary: "撤销注销", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: CancelDeleteAccountRequestSchema, responseSchema: DoneSchema },
  { operationId: "get_account_jobs_id", method: "GET", path: "/account/jobs/{id}", tag: "account", permission: "U", summary: "查看本人进度", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", paramsSchema: IdParamSchema, responseSchema: JobSchema },
  { operationId: "post_account_jobs_id_cancel", method: "POST", path: "/account/jobs/{id}/cancel", tag: "account", permission: "R", summary: "取消未执行作业", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, requestSchema: EmptyObjectSchema, responseSchema: DoneSchema },
  { operationId: "post_account_jobs_id_download", method: "POST", path: "/account/jobs/{id}/download", tag: "account", permission: "R", summary: "一次下载", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "file", responseSchemaName: "File", paramsSchema: IdParamSchema, requestSchema: EmptyObjectSchema },
  { operationId: "get_legal_slug", method: "GET", path: "/legal/{slug}", tag: "account", permission: "G", summary: "已发布条款", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Document", paramsSchema: LegalParamsSchema, querySchema: LegalQuerySchema, responseSchema: DocumentSchema },
  { operationId: "post_legal_consent", method: "POST", path: "/legal/consent", tag: "account", permission: "U", summary: "记录回执", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: LegalConsentRequestSchema, responseSchema: DoneSchema },
  { operationId: "put_preferences", method: "PUT", path: "/preferences", tag: "account", permission: "G", summary: "保存可选服务偏好", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: UpdatePreferencesRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_invites_validate", method: "POST", path: "/invites/validate", tag: "account", permission: "G", summary: "保存邀请码线索", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Flow", requestSchema: ValidateInviteRequestSchema, responseSchema: FlowSchema },
  { operationId: "get_invites_my", method: "GET", path: "/invites/my", tag: "account", permission: "U", summary: "查看本人邀请码", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: PageQuerySchema, responseSchema: InvitesPageSchema },
  { operationId: "post_invites_my", method: "POST", path: "/invites/my", tag: "account", permission: "U", summary: "创建个人码", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Invite", requestSchema: CreateMyInviteRequestSchema, responseSchema: InviteSchema },
  { operationId: "delete_invites_my_id", method: "DELETE", path: "/invites/my/{id}", tag: "account", permission: "U", summary: "撤销个人码", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, responseSchema: DoneSchema },
  { operationId: "post_invites_waitlist", method: "POST", path: "/invites/waitlist", tag: "account", permission: "G", summary: "申请候补", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Queued", requestSchema: WaitlistRequestSchema, responseSchema: QueuedSchema },

  // ================= forum (33) =================
  { operationId: "get_categories", method: "GET", path: "/categories", tag: "forum", permission: "G", summary: "分类目录", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", responseSchema: CategoriesPageSchema },
  { operationId: "get_tags_suggest", method: "GET", path: "/tags/suggest", tag: "forum", permission: "G", summary: "标签联想", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: TagSuggestQuerySchema, responseSchema: TagsPageSchema },
  { operationId: "post_tags_suggest", method: "POST", path: "/tags/suggest", tag: "forum", permission: "U", summary: "提议标签", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: ProposeTagRequestSchema, responseSchema: DoneSchema },
  { operationId: "get_topics", method: "GET", path: "/topics", tag: "forum", permission: "G", summary: "公开主题", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: TopicsListQuerySchema, responseSchema: TopicsPageSchema },
  { operationId: "post_topics", method: "POST", path: "/topics", tag: "forum", permission: "U", summary: "创建主题", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: CreateTopicRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_topics_id", method: "GET", path: "/topics/{id}", tag: "forum", permission: "G", summary: "主题详情", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Topic", paramsSchema: IdParamSchema, responseSchema: TopicSchema },
  { operationId: "patch_topics_id", method: "PATCH", path: "/topics/{id}", tag: "forum", permission: "U", summary: "编辑主题", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: UpdateTopicRequestSchema, responseSchema: WriteSchema },
  { operationId: "delete_topics_id", method: "DELETE", path: "/topics/{id}", tag: "forum", permission: "U", summary: "撤回主题", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, responseSchema: DoneSchema },
  { operationId: "post_topics_id_accept", method: "POST", path: "/topics/{id}/accept", tag: "forum", permission: "U", summary: "采纳或清空", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AcceptAnswerRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_topics_id_comments", method: "GET", path: "/topics/{id}/comments", tag: "forum", permission: "G", summary: "回复与前置摘要", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", paramsSchema: IdParamSchema, querySchema: TopicCommentsQuerySchema, responseSchema: CommentsPageSchema },
  { operationId: "post_topics_id_comments", method: "POST", path: "/topics/{id}/comments", tag: "forum", permission: "U", summary: "发表回复并可同步报名", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "ReplyWrite", paramsSchema: IdParamSchema, requestSchema: CreateCommentRequestSchema, responseSchema: ReplyWriteSchema },
  { operationId: "get_comments_id", method: "GET", path: "/comments/{id}", tag: "forum", permission: "G", summary: "查看单楼", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Comment", paramsSchema: IdParamSchema, responseSchema: CommentSchema },
  { operationId: "patch_comments_id", method: "PATCH", path: "/comments/{id}", tag: "forum", permission: "U", summary: "修改回复", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: UpdateCommentRequestSchema, responseSchema: WriteSchema },
  { operationId: "delete_comments_id", method: "DELETE", path: "/comments/{id}", tag: "forum", permission: "U", summary: "撤回回复", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, responseSchema: DoneSchema },
  { operationId: "get_drafts", method: "GET", path: "/drafts", tag: "forum", permission: "U", summary: "我的草稿", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: PageQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "put_drafts_context", method: "PUT", path: "/drafts/{context}", tag: "forum", permission: "U", summary: "创建或保存草稿", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: DraftContextParamsSchema, requestSchema: SaveDraftRequestSchema, responseSchema: WriteSchema },
  { operationId: "delete_drafts_context", method: "DELETE", path: "/drafts/{context}", tag: "forum", permission: "U", summary: "移除草稿", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: DraftContextParamsSchema, responseSchema: DoneSchema },
  { operationId: "post_preview", method: "POST", path: "/preview", tag: "forum", permission: "U", summary: "正文预览", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Preview", requestSchema: PreviewRequestSchema, responseSchema: PreviewSchema },
  { operationId: "put_reactions", method: "PUT", path: "/reactions", tag: "forum", permission: "U", summary: "设置赞反对或清空", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: PutReactionRequestSchema, responseSchema: DoneSchema },
  { operationId: "put_bookmarks", method: "PUT", path: "/bookmarks", tag: "forum", permission: "U", summary: "设置收藏", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: PutBookmarkRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_awards", method: "POST", path: "/awards", tag: "forum", permission: "U", summary: "赠送一点", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: CreateAwardTipRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_reports", method: "POST", path: "/reports", tag: "forum", permission: "U", summary: "举报含疑似灌水", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: CreateReportRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_rulings", method: "GET", path: "/rulings", tag: "forum", permission: "G", summary: "公开裁决", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: PageQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_appeals", method: "GET", path: "/appeals", tag: "forum", permission: "U", summary: "本人案件", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: PageQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_appeals", method: "POST", path: "/appeals", tag: "forum", permission: "U", summary: "提交复议", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: CreateAppealRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_appeals_id", method: "GET", path: "/appeals/{id}", tag: "forum", permission: "U", summary: "本人案件详情", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, responseSchema: GenericRecordSchema },
  { operationId: "get_search", method: "GET", path: "/search", tag: "forum", permission: "G", summary: "搜索", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: SearchQuerySchema, responseSchema: SearchPageSchema },
  { operationId: "post_uploads", method: "POST", path: "/uploads", tag: "forum", permission: "U", summary: "上传图片", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Asset", requestSchema: UploadAssetMetaSchema, responseSchema: AssetSchema },
  { operationId: "get_uploads_id", method: "GET", path: "/uploads/{id}", tag: "forum", permission: "G", summary: "获取可见图片", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "image", responseSchemaName: "Image", paramsSchema: IdParamSchema },
  { operationId: "get_topics_id_md", method: "GET", path: "/topics/{id}/md", tag: "forum", permission: "G", summary: "纯文本镜像", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "markdown", responseSchemaName: "Markdown", paramsSchema: IdParamSchema },
  { operationId: "get_og_topic_id", method: "GET", path: "/og/topic/{id}", tag: "forum", permission: "G", summary: "分享图片", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "image", responseSchemaName: "Image", paramsSchema: IdParamSchema },
  { operationId: "get_healthz", method: "GET", path: "/healthz", tag: "forum", permission: "G", summary: "进程存活", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Health", responseSchema: HealthSchema },
  { operationId: "get_readyz", method: "GET", path: "/readyz", tag: "forum", permission: "I", summary: "依赖就绪", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Health", responseSchema: HealthSchema },

  // ================= console (54) =================
  { operationId: "get_admin_overview", method: "GET", path: "/admin/overview", tag: "console", permission: "M", summary: "仪表盘", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", responseSchema: GenericRecordSchema },
  { operationId: "get_admin_moderation_queue", method: "GET", path: "/admin/moderation/queue", tag: "console", permission: "M", summary: "审核队列", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminModerationQueueQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_moderation_action", method: "POST", path: "/admin/moderation/action", tag: "console", permission: "M", summary: "逐项处理内容", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Batch", requestSchema: AdminModerationActionRequestSchema, responseSchema: BatchSchema },
  { operationId: "get_admin_cases_id", method: "GET", path: "/admin/cases/{id}", tag: "console", permission: "M", summary: "案件上下文", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, responseSchema: GenericRecordSchema },
  { operationId: "post_admin_cases_id_claim", method: "POST", path: "/admin/cases/{id}/claim", tag: "console", permission: "M", summary: "领取案件", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: EmptyObjectSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_cases_id_decision", method: "POST", path: "/admin/cases/{id}/decision", tag: "console", permission: "M", summary: "作出决定", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminCaseDecisionRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_appeals", method: "GET", path: "/admin/appeals", tag: "console", permission: "M", summary: "申诉队列", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminAppealsQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_appeals_id_resolve", method: "POST", path: "/admin/appeals/{id}/resolve", tag: "console", permission: "M", summary: "申诉裁决", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminResolveAppealRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_users_search", method: "POST", path: "/admin/users/search", tag: "console", permission: "A", summary: "用户检索", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", requestSchema: AdminUsersSearchRequestSchema, responseSchema: GenericPageSchema },
  { operationId: "get_admin_users_id", method: "GET", path: "/admin/users/{id}", tag: "console", permission: "A", summary: "受限账号详情", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, responseSchema: GenericRecordSchema },
  { operationId: "post_admin_users_id_action", method: "POST", path: "/admin/users/{id}/action", tag: "console", permission: "A", summary: "用户处置与设备撤销", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminUserActionRequestSchema, responseSchema: WriteSchema },
  { operationId: "put_admin_users_id_role", method: "PUT", path: "/admin/users/{id}/role", tag: "console", permission: "O", summary: "设置角色范围", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminUserRoleRequestSchema, responseSchema: WriteSchema },
  { operationId: "put_admin_users_id_badges", method: "PUT", path: "/admin/users/{id}/badges", tag: "console", permission: "A", summary: "授予或回收", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminUserBadgeRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_tags", method: "GET", path: "/admin/tags", tag: "console", permission: "A", summary: "配置实体列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminEntityListQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_admin_categories", method: "GET", path: "/admin/categories", tag: "console", permission: "A", summary: "配置实体列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminEntityListQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_admin_badges", method: "GET", path: "/admin/badges", tag: "console", permission: "A", summary: "配置实体列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminEntityListQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_admin_announcements", method: "GET", path: "/admin/announcements", tag: "console", permission: "A", summary: "配置实体列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminEntityListQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_tags", method: "POST", path: "/admin/tags", tag: "console", permission: "A", summary: "新建配置实体", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminCreateTagRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_categories", method: "POST", path: "/admin/categories", tag: "console", permission: "A", summary: "新建配置实体", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminCreateCategoryRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_badges", method: "POST", path: "/admin/badges", tag: "console", permission: "A", summary: "新建配置实体", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminCreateBadgeRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_announcements", method: "POST", path: "/admin/announcements", tag: "console", permission: "A", summary: "新建配置实体", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminCreateAnnouncementRequestSchema, responseSchema: WriteSchema },
  { operationId: "patch_admin_tags_id", method: "PATCH", path: "/admin/tags/{id}", tag: "console", permission: "A", summary: "修改或停用配置实体", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminUpdateTagRequestSchema, responseSchema: WriteSchema },
  { operationId: "patch_admin_categories_id", method: "PATCH", path: "/admin/categories/{id}", tag: "console", permission: "A", summary: "修改或停用配置实体", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminUpdateCategoryRequestSchema, responseSchema: WriteSchema },
  { operationId: "patch_admin_badges_id", method: "PATCH", path: "/admin/badges/{id}", tag: "console", permission: "A", summary: "修改或停用配置实体", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminUpdateBadgeRequestSchema, responseSchema: WriteSchema },
  { operationId: "patch_admin_announcements_id", method: "PATCH", path: "/admin/announcements/{id}", tag: "console", permission: "A", summary: "修改或停用配置实体", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminUpdateAnnouncementRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_tags_merge", method: "POST", path: "/admin/tags/merge", tag: "console", permission: "A", summary: "标签合并", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminMergeTagsRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_categories_move", method: "POST", path: "/admin/categories/move", tag: "console", permission: "A", summary: "分类迁移", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminMoveCategoryRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_invites", method: "GET", path: "/admin/invites", tag: "console", permission: "A", summary: "全部邀请码", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminInvitesQuerySchema, responseSchema: InvitesPageSchema },
  { operationId: "post_admin_invites", method: "POST", path: "/admin/invites", tag: "console", permission: "A", summary: "批量发码", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Batch", requestSchema: AdminCreateInvitesRequestSchema, responseSchema: BatchSchema },
  { operationId: "delete_admin_invites_id", method: "DELETE", path: "/admin/invites/{id}", tag: "console", permission: "A", summary: "撤销活动码", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, responseSchema: DoneSchema },
  { operationId: "get_admin_invites_tree", method: "GET", path: "/admin/invites/tree", tag: "console", permission: "A", summary: "分层邀请", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminInviteTreeQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_admin_invites_waitlist", method: "GET", path: "/admin/invites/waitlist", tag: "console", permission: "A", summary: "候补列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminWaitlistQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_invites_waitlist", method: "POST", path: "/admin/invites/waitlist", tag: "console", permission: "A", summary: "审批候补", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminWaitlistDecisionRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_settings", method: "GET", path: "/admin/settings", tag: "console", permission: "A", summary: "配置与修订", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", querySchema: GetSettingsQuerySchema, responseSchema: SettingsRecordResponseSchema },
  { operationId: "put_admin_settings", method: "PUT", path: "/admin/settings", tag: "console", permission: "A", summary: "校验草稿或发布站点配置", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", requestSchema: UpdateSettingsRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_integrations_service", method: "GET", path: "/admin/integrations/{service}", tag: "console", permission: "O", summary: "读取脱敏连接状态", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IntegrationServiceParamsSchema, responseSchema: IntegrationRecordResponseSchema },
  { operationId: "put_admin_integrations_service", method: "PUT", path: "/admin/integrations/{service}", tag: "console", permission: "O", summary: "更新集成配置", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IntegrationServiceParamsSchema, requestSchema: UpdateIntegrationRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_integrations_service_test", method: "POST", path: "/admin/integrations/{service}/test", tag: "console", permission: "O", summary: "验证连接或测邮", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", paramsSchema: IntegrationServiceParamsSchema, requestSchema: EmptyObjectSchema, responseSchema: JobSchema },
  { operationId: "get_admin_mail_logs", method: "GET", path: "/admin/mail/logs", tag: "console", permission: "A", summary: "投递日志", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminMailLogsQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_mail_id_retry", method: "POST", path: "/admin/mail/{id}/retry", tag: "console", permission: "A", summary: "受控重试", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", paramsSchema: IdParamSchema, requestSchema: AdminMailRetryRequestSchema, responseSchema: JobSchema },
  { operationId: "post_admin_mail_preview", method: "POST", path: "/admin/mail/preview", tag: "console", permission: "A", summary: "虚拟数据预览", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Preview", requestSchema: AdminMailPreviewRequestSchema, responseSchema: PreviewSchema },
  { operationId: "get_admin_legal", method: "GET", path: "/admin/legal", tag: "console", permission: "A", summary: "法律历史", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminLegalQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_legal", method: "POST", path: "/admin/legal", tag: "console", permission: "A", summary: "新版草稿", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminCreateLegalDraftRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_legal_id_publish", method: "POST", path: "/admin/legal/{id}/publish", tag: "console", permission: "A", summary: "定时或立即发布", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminPublishLegalRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_privacy", method: "GET", path: "/admin/privacy", tag: "console", permission: "A", summary: "权利请求列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminPrivacyQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_privacy_id_action", method: "POST", path: "/admin/privacy/{id}/action", tag: "console", permission: "A", summary: "分派及记录结果", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminPrivacyActionRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_audit", method: "GET", path: "/admin/audit", tag: "console", permission: "A", summary: "审计检索", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminAuditQuerySchema, responseSchema: AuditPageSchema },
  { operationId: "get_admin_jobs", method: "GET", path: "/admin/jobs", tag: "console", permission: "A", summary: "后台任务", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminJobsQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_jobs_id_retry", method: "POST", path: "/admin/jobs/{id}/retry", tag: "console", permission: "O", summary: "重放死信", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", paramsSchema: IdParamSchema, requestSchema: AdminRetryJobRequestSchema, responseSchema: JobSchema },
  { operationId: "get_admin_upgrade", method: "GET", path: "/admin/upgrade", tag: "console", permission: "O", summary: "发布历史", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: PageQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_upgrade_check", method: "POST", path: "/admin/upgrade/check", tag: "console", permission: "O", summary: "签名及预检", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", requestSchema: EmptyObjectSchema, responseSchema: JobSchema },
  { operationId: "post_admin_upgrade_apply", method: "POST", path: "/admin/upgrade/apply", tag: "console", permission: "O", summary: "应用签名版本", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", requestSchema: AdminUpgradeReleaseRequestSchema, responseSchema: JobSchema },
  { operationId: "post_admin_upgrade_rollback", method: "POST", path: "/admin/upgrade/rollback", tag: "console", permission: "O", summary: "回退兼容版本", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", requestSchema: AdminUpgradeReleaseRequestSchema, responseSchema: JobSchema },
  { operationId: "get_admin_upgrade_stream", method: "GET", path: "/admin/upgrade/stream", tag: "console", permission: "O", summary: "断点续传进度", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "stream", responseSchemaName: "Stream", querySchema: AdminUpgradeStreamQuerySchema },

  // ================= growth (20) =================
  { operationId: "get_growth", method: "GET", path: "/growth", tag: "growth", permission: "U", summary: "成长中心", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Growth", responseSchema: GrowthSchema },
  { operationId: "get_growth_history", method: "GET", path: "/growth/history", tag: "growth", permission: "U", summary: "经验明细", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: GrowthHistoryQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_growth_levels", method: "GET", path: "/growth/levels", tag: "growth", permission: "G", summary: "等级权益", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", responseSchema: GrowthLevelsPageSchema },
  { operationId: "put_growth_visibility", method: "PUT", path: "/growth/visibility", tag: "growth", permission: "U", summary: "保存展示偏好", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", requestSchema: GrowthVisibilityRequestSchema, responseSchema: DoneSchema },
  { operationId: "get_check_ins", method: "GET", path: "/check-ins", tag: "growth", permission: "U", summary: "月历与补签余额", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Calendar", querySchema: CheckInCalendarQuerySchema, responseSchema: CalendarSchema },
  { operationId: "post_check_ins", method: "POST", path: "/check-ins", tag: "growth", permission: "U", summary: "实签", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Attendance", requestSchema: EmptyObjectSchema, responseSchema: AttendanceSchema },
  { operationId: "post_check_ins_repair", method: "POST", path: "/check-ins/repair", tag: "growth", permission: "U", summary: "补签", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Attendance", requestSchema: RepairCheckInRequestSchema, responseSchema: AttendanceSchema },
  { operationId: "get_tasks", method: "GET", path: "/tasks", tag: "growth", permission: "U", summary: "任务中心", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: TasksQuerySchema, responseSchema: TasksPageSchema },
  { operationId: "post_tasks_id_claim", method: "POST", path: "/tasks/{id}/claim", tag: "growth", permission: "U", summary: "领取任务", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "TaskResult", paramsSchema: IdParamSchema, requestSchema: EmptyObjectSchema, responseSchema: TaskResultSchema },
  { operationId: "get_rankings", method: "GET", path: "/rankings", tag: "growth", permission: "G", summary: "公开排行榜", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: RankingsQuerySchema, responseSchema: RankingsPageSchema },
  { operationId: "get_rankings_me", method: "GET", path: "/rankings/me", tag: "growth", permission: "U", summary: "本人成绩", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Rank", querySchema: RankingsMeQuerySchema, responseSchema: RankSchema },
  { operationId: "get_admin_growth", method: "GET", path: "/admin/growth", tag: "growth", permission: "A", summary: "经验规则版本", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", responseSchema: GenericRecordSchema },
  { operationId: "put_admin_growth", method: "PUT", path: "/admin/growth", tag: "growth", permission: "A", summary: "预览发布或回退", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", requestSchema: UpdateGrowthRulesRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_growth_adjust", method: "POST", path: "/admin/growth/adjust", tag: "growth", permission: "O", summary: "经验调整", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdjustGrowthRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_tasks", method: "GET", path: "/admin/tasks", tag: "growth", permission: "A", summary: "任务运营", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminEntityListQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_tasks", method: "POST", path: "/admin/tasks", tag: "growth", permission: "A", summary: "创建任务", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: CreateAdminTaskRequestSchema, responseSchema: WriteSchema },
  { operationId: "patch_admin_tasks_id", method: "PATCH", path: "/admin/tasks/{id}", tag: "growth", permission: "A", summary: "编辑发布或停用", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: UpdateAdminTaskRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_rankings", method: "GET", path: "/admin/rankings", tag: "growth", permission: "A", summary: "榜单状态", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", responseSchema: GenericRecordSchema },
  { operationId: "put_admin_rankings", method: "PUT", path: "/admin/rankings", tag: "growth", permission: "A", summary: "开关单榜", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Done", requestSchema: ToggleRankingRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_admin_rankings_rebuild", method: "POST", path: "/admin/rankings/rebuild", tag: "growth", permission: "A", summary: "重算榜单", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", requestSchema: RebuildRankingRequestSchema, responseSchema: JobSchema },

  // ================= giveaways (20) =================
  { operationId: "get_giveaways", method: "GET", path: "/giveaways", tag: "giveaways", permission: "G", summary: "公开活动", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: GiveawaysListQuerySchema, responseSchema: GiveawaysPageSchema },
  { operationId: "post_giveaways", method: "POST", path: "/giveaways", tag: "giveaways", permission: "U", summary: "创建活动草稿", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: GiveawayWriteRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_giveaways_id", method: "GET", path: "/giveaways/{id}", tag: "giveaways", permission: "G", summary: "公开活动及参与规则", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Giveaway", paramsSchema: IdParamSchema, responseSchema: GiveawaySchema },
  { operationId: "patch_giveaways_id", method: "PATCH", path: "/giveaways/{id}", tag: "giveaways", permission: "U", summary: "编辑本人草稿", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: GiveawayWriteRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_giveaways_id_stock", method: "POST", path: "/giveaways/{id}/stock", tag: "giveaways", permission: "R", summary: "添加数字奖品库存", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, requestSchema: AddGiveawayStockRequestSchema, responseSchema: DoneSchema },
  { operationId: "post_giveaways_id_submit", method: "POST", path: "/giveaways/{id}/submit", tag: "giveaways", permission: "U", summary: "提审", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: EmptyObjectSchema, responseSchema: WriteSchema },
  { operationId: "post_giveaways_id_enter", method: "POST", path: "/giveaways/{id}/enter", tag: "giveaways", permission: "U", summary: "免费报名", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Entry", paramsSchema: IdParamSchema, requestSchema: EnterGiveawayRequestSchema, responseSchema: EntrySchema },
  { operationId: "delete_giveaways_id_enter", method: "DELETE", path: "/giveaways/{id}/enter", tag: "giveaways", permission: "U", summary: "退出报名", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, responseSchema: DoneSchema },
  { operationId: "get_giveaways_id_results", method: "GET", path: "/giveaways/{id}/results", tag: "giveaways", permission: "G", summary: "脱敏开奖公示", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", paramsSchema: IdParamSchema, querySchema: PageQuerySchema, responseSchema: GiveawayResultsPageSchema },
  { operationId: "get_account_giveaways", method: "GET", path: "/account/giveaways", tag: "giveaways", permission: "U", summary: "我的活动与领奖", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AccountGiveawaysQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_account_giveaways_id", method: "GET", path: "/account/giveaways/{id}", tag: "giveaways", permission: "U", summary: "本人报名及主办状态", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, responseSchema: GenericRecordSchema },
  { operationId: "post_awards_id_claim", method: "POST", path: "/awards/{id}/claim", tag: "giveaways", permission: "R", summary: "领取奖品", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Award", paramsSchema: IdParamSchema, requestSchema: ClaimAwardRequestSchema, responseSchema: AwardSchema },
  { operationId: "post_awards_id_decline", method: "POST", path: "/awards/{id}/decline", tag: "giveaways", permission: "R", summary: "放弃领取", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Award", paramsSchema: IdParamSchema, requestSchema: DeclineAwardRequestSchema, responseSchema: AwardSchema },
  { operationId: "post_awards_id_reveal", method: "POST", path: "/awards/{id}/reveal", tag: "giveaways", permission: "R", summary: "本人查看兑换码", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Secret", paramsSchema: IdParamSchema, requestSchema: EmptyObjectSchema, responseSchema: SecretSchema },
  { operationId: "get_admin_giveaways", method: "GET", path: "/admin/giveaways", tag: "giveaways", permission: "A", summary: "活动审核队列", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: GiveawaysListQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_admin_giveaways_id", method: "GET", path: "/admin/giveaways/{id}", tag: "giveaways", permission: "A", summary: "活动审计和库存", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, responseSchema: GenericRecordSchema },
  { operationId: "post_admin_giveaways_id_review", method: "POST", path: "/admin/giveaways/{id}/review", tag: "giveaways", permission: "A", summary: "审核暂停恢复或取消", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: ReviewGiveawayRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_giveaways_id_retry", method: "POST", path: "/admin/giveaways/{id}/retry", tag: "giveaways", permission: "O", summary: "重试异常作业", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Job", paramsSchema: IdParamSchema, requestSchema: AdminRetryJobRequestSchema, responseSchema: JobSchema },
  { operationId: "post_admin_awards_id_address", method: "POST", path: "/admin/awards/{id}/address", tag: "giveaways", permission: "O", summary: "按需查看收件信息", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, requestSchema: AdminRetryJobRequestSchema, responseSchema: GenericRecordSchema },
  { operationId: "post_admin_awards_id_deliver", method: "POST", path: "/admin/awards/{id}/deliver", tag: "giveaways", permission: "O", summary: "记录发放", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Award", paramsSchema: IdParamSchema, requestSchema: DeliverAwardRequestSchema, responseSchema: AwardSchema },

  // ================= outbound (8) =================
  { operationId: "post_outbound_ref_report", method: "POST", path: "/outbound/{ref}/report", tag: "outbound", permission: "U", summary: "链接举报或误拦申诉", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: OutboundRefParamsSchema, requestSchema: ReportOutboundRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_links", method: "GET", path: "/admin/links", tag: "outbound", permission: "A", summary: "域名规则列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminLinksQuerySchema, responseSchema: DomainRulesPageSchema },
  { operationId: "post_admin_links", method: "POST", path: "/admin/links", tag: "outbound", permission: "A", summary: "新增规则", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", requestSchema: CreateDomainRuleRequestSchema, responseSchema: WriteSchema },
  { operationId: "patch_admin_links_id", method: "PATCH", path: "/admin/links/{id}", tag: "outbound", permission: "A", summary: "修订或停用", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: UpdateDomainRuleRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_links_id_revert", method: "POST", path: "/admin/links/{id}/revert", tag: "outbound", permission: "A", summary: "回退规则", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: RevertDomainRuleRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_outbound_inspect", method: "POST", path: "/admin/outbound/inspect", tag: "outbound", permission: "A", summary: "模拟判定", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Verdict", requestSchema: InspectOutboundRequestSchema, responseSchema: VerdictSchema },
  { operationId: "get_admin_links_reports", method: "GET", path: "/admin/links/reports", tag: "outbound", permission: "A", summary: "举报与复议", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: LinkReportsQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_admin_links_stats", method: "GET", path: "/admin/links/stats", tag: "outbound", permission: "A", summary: "去标识汇总", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: LinkStatsQuerySchema, responseSchema: LinkStatsPageSchema },

  // ================= moderators (9) =================
  { operationId: "get_categories_id_moderators", method: "GET", path: "/categories/{id}/moderators", tag: "moderators", permission: "G", summary: "在任版主名录", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", paramsSchema: IdParamSchema, responseSchema: ModeratorsPageSchema },
  { operationId: "get_account_moderation", method: "GET", path: "/account/moderation", tag: "moderators", permission: "U", summary: "我的任命与任期", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", responseSchema: GenericPageSchema },
  { operationId: "post_account_moderation_id_respond", method: "POST", path: "/account/moderation/{id}/respond", tag: "moderators", permission: "R", summary: "接受或拒绝任命", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: RespondModerationRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_admin_moderators", method: "GET", path: "/admin/moderators", tag: "moderators", permission: "O", summary: "版主授权记录", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AdminModeratorsQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_moderators", method: "POST", path: "/admin/moderators", tag: "moderators", permission: "O", summary: "分区任命邀请", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Batch", requestSchema: AssignModeratorRequestSchema, responseSchema: BatchSchema },
  { operationId: "patch_admin_moderators_id", method: "PATCH", path: "/admin/moderators/{id}", tag: "moderators", permission: "O", summary: "缩权续期暂停恢复或撤销", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: UpdateModeratorRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_moderation_workbench", method: "GET", path: "/moderation/workbench", tag: "moderators", permission: "M", summary: "版主工作台", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: ModeratorWorkbenchQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_cases_id_transfer", method: "POST", path: "/admin/cases/{id}/transfer", tag: "moderators", permission: "M", summary: "回避或移交案件", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: TransferCaseRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_admin_cases_id_local_action", method: "POST", path: "/admin/cases/{id}/local-action", tag: "moderators", permission: "M", summary: "警告或辖区禁言", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: CaseLocalActionRequestSchema, responseSchema: WriteSchema },

  // ================= topic_author (7) =================
  { operationId: "get_topics_id_actions", method: "GET", path: "/topics/{id}/actions", tag: "topic_author", permission: "U", summary: "读取本人可执行动作", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Actions", paramsSchema: IdParamSchema, responseSchema: ActionsSchema },
  { operationId: "post_topics_id_updates", method: "POST", path: "/topics/{id}/updates", tag: "topic_author", permission: "U", summary: "楼主追加说明", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: CreateTopicUpdateRequestSchema, responseSchema: WriteSchema },
  { operationId: "put_topics_id_recommend", method: "PUT", path: "/topics/{id}/recommend", tag: "topic_author", permission: "U", summary: "推荐或撤销推荐", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: RecommendCommentRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_topics_id_requests", method: "POST", path: "/topics/{id}/requests", tag: "topic_author", permission: "U", summary: "提交主题申请", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: CreateTopicRequestBodySchema, responseSchema: WriteSchema },
  { operationId: "get_account_topic_requests", method: "GET", path: "/account/topic-requests", tag: "topic_author", permission: "U", summary: "我的主题申请", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: AccountTopicRequestsQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "delete_account_topic_requests_id", method: "DELETE", path: "/account/topic-requests/{id}", tag: "topic_author", permission: "U", summary: "撤销未决申请", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, responseSchema: DoneSchema },
  { operationId: "post_admin_topic_requests_id_resolve", method: "POST", path: "/admin/topic-requests/{id}/resolve", tag: "topic_author", permission: "M", summary: "审批楼主申请", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: ResolveTopicRequestBodySchema, responseSchema: WriteSchema },

  // ================= comment_draw (4) =================
  { operationId: "post_giveaways_id_topic_permission", method: "POST", path: "/giveaways/{id}/topic-permission", tag: "comment_draw", permission: "U", summary: "楼主确认或拒绝官方关联请求", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: TopicPermissionRespondRequestSchema, responseSchema: WriteSchema },
  { operationId: "get_giveaways_id_participation", method: "GET", path: "/giveaways/{id}/participation", tag: "comment_draw", permission: "U", summary: "本人参与状态及原楼", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Participation", paramsSchema: IdParamSchema, responseSchema: ParticipationSchema },
  { operationId: "get_admin_giveaways_id_snapshots", method: "GET", path: "/admin/giveaways/{id}/snapshots", tag: "comment_draw", permission: "A", summary: "查看审计快照", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", paramsSchema: IdParamSchema, querySchema: PageQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "post_admin_giveaways_id_review_entry", method: "POST", path: "/admin/giveaways/{id}/review-entry", tag: "comment_draw", permission: "A", summary: "按复核案件处理争议资格", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: true, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: ReviewGiveawayEntryRequestSchema, responseSchema: WriteSchema },

  // ================= works & reading (RC.4.2 R5, 16) =================
  { operationId: "post_topics_id_read_state", method: "POST", path: "/topics/{id}/read-state", tag: "forum", permission: "U", summary: "上报跨设备阅读进度", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, requestSchema: TopicReadStateRequestSchema, responseSchema: GenericRecordSchema },
  { operationId: "get_works", method: "GET", path: "/works", tag: "works", permission: "G", summary: "公开作品列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", querySchema: WorksListQuerySchema, responseSchema: GenericPageSchema },
  { operationId: "get_works_id", method: "GET", path: "/works/{id}", tag: "works", permission: "G", summary: "作品详情与可用动作", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, responseSchema: GenericRecordSchema },
  { operationId: "patch_works_id", method: "PATCH", path: "/works/{id}", tag: "works", permission: "A", summary: "管理精选或停用状态", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, responseSchema: WriteSchema },
  { operationId: "post_works_id_versions", method: "POST", path: "/works/{id}/versions", tag: "works", permission: "U", summary: "创建作品新版本草稿", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: CreateWorkVersionRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_work_versions_id_submit", method: "POST", path: "/work-versions/{id}/submit", tag: "works", permission: "U", summary: "提交版本审核", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: SubmitWorkVersionRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_work_versions_id_review", method: "POST", path: "/work-versions/{id}/review", tag: "works", permission: "M", summary: "独立审核或暂停撤销", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", paramsSchema: IdParamSchema, requestSchema: AdminWorkReviewRequestSchema, responseSchema: WriteSchema },
  { operationId: "post_work_versions_id_retests", method: "POST", path: "/work-versions/{id}/retests", tag: "works", permission: "U", summary: "原反馈者提交复测", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, requestSchema: WorkRetestRequestSchema, responseSchema: GenericRecordSchema },
  { operationId: "get_work_versions_id_runtime_status", method: "GET", path: "/work-versions/{id}/runtime-status", tag: "works", permission: "G", summary: "查询版本实时运行许可", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, responseSchema: GenericRecordSchema },
  { operationId: "post_work_media", method: "POST", path: "/work-media", tag: "works", permission: "U", summary: "私有隔离上传作品图片", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", responseSchema: GenericRecordSchema },
  { operationId: "get_work_media_id", method: "GET", path: "/work-media/{id}", tag: "works", permission: "G", summary: "读取已审派生图片", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "image", responseSchemaName: "Bin", paramsSchema: IdParamSchema },
  { operationId: "delete_work_media_id", method: "DELETE", path: "/work-media/{id}", tag: "works", permission: "U", summary: "删除未占用作品图片", requiresCsrf: true, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Done", paramsSchema: IdParamSchema, responseSchema: DoneSchema },
  { operationId: "post_comments_id_feedback", method: "POST", path: "/comments/{id}/feedback", tag: "works", permission: "U", summary: "作品作者标记建议状态", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Record", paramsSchema: IdParamSchema, requestSchema: WorkFeedbackRequestSchema, responseSchema: GenericRecordSchema },
  { operationId: "get_admin_works", method: "GET", path: "/admin/works", tag: "works", permission: "M", summary: "五栏安全审核队列", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", responseSchema: GenericPageSchema },
  { operationId: "get_admin_works_controls", method: "GET", path: "/admin/works/controls", tag: "works", permission: "M", summary: "查看应急停用控制列表", requiresCsrf: false, requiresIdempotency: false, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Page", responseSchema: GenericPageSchema },
  { operationId: "post_admin_works_controls", method: "POST", path: "/admin/works/controls", tag: "works", permission: "A", summary: "应急停用或恢复", requiresCsrf: true, requiresIdempotency: true, requiresIfMatch: false, responseFormat: "json", responseSchemaName: "Write", requestSchema: AdminWorkControlRequestSchema, responseSchema: WriteSchema },
];

export const CONTRACT_REGISTRY: readonly ContractEntry[] = Object.freeze(RAW_ENTRIES);

const BY_METHOD_PATH = new Map<string, ContractEntry>();
const BY_OP_ID = new Map<string, ContractEntry>();
const UNIQUE_PATHS = new Set<string>();

for (const entry of CONTRACT_REGISTRY) {
  BY_METHOD_PATH.set(`${entry.method} ${entry.path}`, entry);
  BY_OP_ID.set(entry.operationId, entry);
  UNIQUE_PATHS.add(entry.path);
}

export function findContract(method: HttpMethod, path: string): ContractEntry | undefined {
  return BY_METHOD_PATH.get(`${method} ${path}`);
}

export function getContractByOperationId(operationId: string): ContractEntry | undefined {
  return BY_OP_ID.get(operationId);
}

export function getRegistryStats(): {
  uniquePaths: number;
  operations: number;
  uniqueOperationIds: number;
} {
  return {
    uniquePaths: UNIQUE_PATHS.size,
    operations: CONTRACT_REGISTRY.length,
    uniqueOperationIds: BY_OP_ID.size,
  };
}
