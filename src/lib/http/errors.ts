/**
 * OpenForum v1.2 稳定错误码全集（覆盖 docs/13-http.md、docs/20-contracts.md、docs/23-role-contracts.md）。
 * 所有 API 失败响应均使用此处定义的 code 与对应 HTTP 状态码。
 */
export const ERROR_HTTP_STATUS = {
  // docs/13-http.md 基础与通用错误
  BAD_REQUEST: 400,
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  CSRF_INVALID: 403,
  ORIGIN_INVALID: 403,
  REAUTH_REQUIRED: 403,
  MFA_REQUIRED: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  VERSION_CONFLICT: 409,
  POLICY_CHANGED: 409,
  INVITE_REQUIRED: 409,
  INVITE_INVALID: 409,
  IDENTITY_CONFLICT: 409,
  INSUFFICIENT_POINTS: 409,
  IDEMPOTENCY_CONFLICT: 409,
  TOKEN_EXPIRED: 410,
  TOO_LARGE: 413,
  UNSUPPORTED_MEDIA: 415,
  PRECONDITION_REQUIRED: 428,
  RATE_LIMITED: 429,
  SANDBOX_RESTRICTED: 429,
  INTERNAL_ERROR: 500,
  MAINTENANCE_MODE: 503,
  DEPENDENCY_UNAVAILABLE: 503,

  // docs/20-contracts.md 成长、活动、外链扩展错误
  ACCOUNT_RESTRICTED: 403,
  LEVEL_REQUIRED: 403,
  ENTRY_INELIGIBLE: 403,
  OUTBOUND_BLOCKED: 403,
  SOURCE_UNAVAILABLE: 404,
  TASK_NOT_READY: 409,
  REPAIR_QUOTA_USED: 409,
  ENTRY_FULL: 409,
  RULES_CHANGED: 409,
  DRAW_ALREADY_COMMITTED: 409,
  AWARD_EXPIRED: 409,
  LINK_EXPIRED: 410,
  DAY_OUT_OF_RANGE: 422,
  POLICY_UNAVAILABLE: 503,

  // docs/23-role-contracts.md 角色任期、楼主权限、评论报名扩展错误
  SCOPE_DENIED: 403,
  RECUSAL_REQUIRED: 403,
  OP_NOT_ALLOWED: 403,
  SCOPE_EXPIRED: 409,
  ENTRY_METHOD_MISMATCH: 409,
  ENTRY_CLOSED: 409,
  TOPIC_ACTIVITY_CONFLICT: 409,
  PHRASE_MISMATCH: 422,
  KEYWORD_MISSING: 422,
  REPLY_TOO_SHORT: 422,
} as const;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;

export const DEFAULT_ERROR_MESSAGES: Record<ErrorCode, string> = {
  BAD_REQUEST: "请求格式不正确",
  VALIDATION_ERROR: "提交字段未通过校验",
  UNAUTHORIZED: "请先登录",
  FORBIDDEN: "无权执行此操作",
  CSRF_INVALID: "安全校验令牌无效，请刷新页面后重试",
  ORIGIN_INVALID: "请求来源未获授权",
  REAUTH_REQUIRED: "请先完成近期身份验证",
  MFA_REQUIRED: "请先完成二步验证",
  NOT_FOUND: "请求的资源不存在或不可见",
  METHOD_NOT_ALLOWED: "不支持的请求方法",
  VERSION_CONFLICT: "内容已更新，请比较后重试",
  POLICY_CHANGED: "规则或政策已更新，请重新确认",
  INVITE_REQUIRED: "当前站点需要邀请码才能注册",
  INVITE_INVALID: "邀请码无效或已使用",
  IDENTITY_CONFLICT: "该第三方身份或邮箱已关联其他账号",
  INSUFFICIENT_POINTS: "余额不足",
  IDEMPOTENCY_CONFLICT: "相同幂等键被用于不同的请求参数",
  TOKEN_EXPIRED: "验证链接或令牌已过期",
  TOO_LARGE: "请求内容超出大小限制",
  UNSUPPORTED_MEDIA: "不支持的媒体类型",
  PRECONDITION_REQUIRED: "缺少版本校验头 If-Match",
  RATE_LIMITED: "操作过于频繁，请稍后重试",
  SANDBOX_RESTRICTED: "当前内容或操作触发风控限制，请稍后重试",
  INTERNAL_ERROR: "服务暂时出错，请凭请求编号重试",
  MAINTENANCE_MODE: "站点正在维护中，请稍后重试",
  DEPENDENCY_UNAVAILABLE: "依赖服务暂不可用，请稍后重试",

  ACCOUNT_RESTRICTED: "当前账号处于受限状态",
  LEVEL_REQUIRED: "当前成长等级不满足要求",
  ENTRY_INELIGIBLE: "当前账号不满足该活动参与条件",
  OUTBOUND_BLOCKED: "此链接已被安全策略限制",
  SOURCE_UNAVAILABLE: "来源内容已不可见或已删除",
  TASK_NOT_READY: "任务尚未满足领取条件",
  REPAIR_QUOTA_USED: "本期补签配额已用完",
  ENTRY_FULL: "活动参与名额已满",
  RULES_CHANGED: "活动规则已变更，请重新核对",
  DRAW_ALREADY_COMMITTED: "该活动已完成开奖，不可变更",
  AWARD_EXPIRED: "奖品领取窗口已过期",
  LINK_EXPIRED: "跳转链接已失效，请从原文重新打开",
  DAY_OUT_OF_RANGE: "指定日期不在允许范围内",
  POLICY_UNAVAILABLE: "策略服务暂不可用，请稍后重试",

  SCOPE_DENIED: "无该分类或范围的版主权限",
  RECUSAL_REQUIRED: "存在利益相关关系，须回避并移交其他管理员复核",
  OP_NOT_ALLOWED: "当前活动不允许楼主本人参与",
  SCOPE_EXPIRED: "版主任期已到期、暂停或撤销",
  ENTRY_METHOD_MISMATCH: "报名方式与活动配置不一致",
  ENTRY_CLOSED: "活动已截止或暂停报名",
  TOPIC_ACTIVITY_CONFLICT: "该主题已绑定其他进行中的活动",
  PHRASE_MISMATCH: "回复口令不匹配，请核对后重试",
  KEYWORD_MISSING: "回复未包含要求的关键字",
  REPLY_TOO_SHORT: "回复字数未达到活动要求",
};

export interface AppErrorOptions {
  message?: string;
  status?: number;
  details?: Record<string, unknown>;
  retryAfter?: number;
  cause?: unknown;
}

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;
  public readonly retryAfter?: number;

  constructor(code: ErrorCode, options: AppErrorOptions = {}) {
    super(options.message ?? DEFAULT_ERROR_MESSAGES[code], {
      cause: options.cause,
    });
    this.name = "AppError";
    this.code = code;
    this.status = options.status ?? ERROR_HTTP_STATUS[code];
    this.details = options.details;
    this.retryAfter = options.retryAfter;
  }
}

export function getHttpStatus(code: ErrorCode): number {
  return ERROR_HTTP_STATUS[code];
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
