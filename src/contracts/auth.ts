import { z } from "zod";
import {
  DecimalIdListSchema,
  DecimalIdSchema,
  EmailInputSchema,
  IsoDateTimeSchema,
  PageNumberSchema,
  PasswordInputSchema,
  SafeLocalPathSchema,
  UsernameSchema,
} from "./common";

export const UserRoleSchema = z.enum(["user", "moderator", "admin", "owner"]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const UserStatusSchema = z.enum([
  "active",
  "restricted",
  "banned",
  "closing",
  "erased",
]);
export type UserStatus = z.infer<typeof UserStatusSchema>;

export const AuthProviderSchema = z.enum(["google", "github"]);
export type AuthProvider = z.infer<typeof AuthProviderSchema>;

export const AuthMethodSchema = z.enum(["password", "google", "github", "onetap"]);

export const FlowNextSchema = z.enum([
  "login",
  "verify_email",
  "complete_signup",
  "mfa",
  "link",
  "waitlist",
  "reauth",
  "done",
]);
export type FlowNext = z.infer<typeof FlowNextSchema>;

export const ContextSchema = z.strictObject({
  csrf: z.string().min(16).max(256),
  methods: z.array(AuthMethodSchema).max(10),
  registrationMode: z.enum(["open", "hybrid", "invite_only", "closed"]),
  registrationAvailable: z.boolean().optional(),
  registrationUnavailableReason: z.string().max(64).nullable().optional(),
  registrationUnavailableMessage: z.string().max(512).nullable().optional(),
  missingLegalSlugs: z.array(z.string().max(32)).max(10).optional(),
  mailDelivery: z
    .strictObject({
      kind: z.enum(["real_smtp", "local_mailpit", "unconfigured"]),
      canSendPublicSelfService: z.boolean(),
      message: z.string().max(512),
    })
    .optional(),
  passwordResetAvailable: z.boolean().optional(),
  passwordResetUnavailableMessage: z.string().max(512).nullable().optional(),
});
export type ContextDto = z.infer<typeof ContextSchema>;

export const MfaRotateEnrollmentSchema = z.strictObject({
  challengeId: z.string().min(1).max(256),
  secret: z.string().min(16).max(256),
  otpauthUrl: z.string().min(16).max(512).refine((v) => v.startsWith("otpauth://totp/"), "无效 TOTP 配对 URI"),
  qrCodeDataUrl: z.string().startsWith("data:image/png;base64,").max(16384),
  expiresAt: IsoDateTimeSchema,
});

export const MfaRotateReceiptSchema = z.strictObject({
  recoveryCodes: z.array(z.string().min(8).max(64)).min(1).max(20),
  revokedSessions: z.number().int().min(0),
  requiresRelogin: z.boolean(),
});

export const MfaRecoveryCodesRequestSchema = z.strictObject({
  totp: z.string().trim().regex(/^\d{6}$/, "验证码须为 6 位数字"),
});

export const FlowSchema = z.strictObject({
  next: FlowNextSchema,
  challengeId: z.string().min(1).max(256).optional(),
  redirect: SafeLocalPathSchema.optional(),
});
export type FlowDto = z.infer<typeof FlowSchema>;

export const EnrollmentSchema = z.strictObject({
  challengeId: z.string().min(1).max(256),
  secret: z.string().min(16).max(256),
  otpauthUrl: z.string().min(16).max(512).refine((v) => v.startsWith("otpauth://totp/"), "无效 TOTP 配对 URI"),
  qrCodeDataUrl: z.string().startsWith("data:image/png;base64,").max(16384).optional(),
});
export type EnrollmentDto = z.infer<typeof EnrollmentSchema>;

export const ReceiptSchema = z.strictObject({
  recoveryCodes: z.array(z.string().min(8).max(64)).min(1).max(20),
});
export type ReceiptDto = z.infer<typeof ReceiptSchema>;

export const ChallengeSchema = z.strictObject({
  challengeId: z.string().min(1).max(256),
  nonce: z.string().min(16).max(256),
});
export type ChallengeDto = z.infer<typeof ChallengeSchema>;

export const RedirectSchema = z.strictObject({
  url: z
    .string()
    .url()
    .max(2048)
    .refine(
      (u) =>
        u.startsWith("https://accounts.google.com/") ||
        u.startsWith("https://github.com/login/oauth/"),
      "仅允许固定第三方授权端点",
    ),
});
export type RedirectDto = z.infer<typeof RedirectSchema>;

export const ViewerSchema = z.strictObject({
  id: DecimalIdSchema.optional(),
  username: UsernameSchema.optional(),
  displayName: z.string().max(40).optional(),
  avatarUrl: SafeLocalPathSchema.optional(),
  role: UserRoleSchema,
  status: UserStatusSchema.optional(),
  mfaEnabled: z.boolean(),
  reauthenticated: z.boolean().optional(),
  level: z.number().int().min(1).optional(),
});
export type ViewerDto = z.infer<typeof ViewerSchema>;

export const SessionItemSchema = z.strictObject({
  id: DecimalIdSchema,
  agentLabel: z.string().max(128),
  seenAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
  current: z.boolean(),
  elevated: z.boolean(),
});

const TokenStringSchema = z.string().trim().min(16).max(512);
const TotpCodeSchema = z.string().trim().regex(/^\d{6}$/, "验证码须为 6 位数字");
const RecoveryCodeSchema = z.string().trim().min(8).max(64);
const TurnstileTokenSchema = z.string().trim().min(1).max(2048).optional();

export const InstallEnrollRequestSchema = z.strictObject({
  token: TokenStringSchema,
});

export const InstallClaimRequestSchema = z.strictObject({
  token: TokenStringSchema,
  challengeId: z.string().min(1).max(256),
  password: PasswordInputSchema,
  totp: TotpCodeSchema,
});

export const RegisterRequestSchema = z.strictObject({
  email: EmailInputSchema,
  invite: z.string().trim().min(4).max(64).optional(),
  turnstile: TurnstileTokenSchema,
});

export const VerifyEmailRequestSchema = z.strictObject({
  token: TokenStringSchema,
});

export const LoginRequestSchema = z.strictObject({
  email: EmailInputSchema,
  password: z.string().min(1).max(512),
  returnTo: SafeLocalPathSchema.optional(),
  turnstile: TurnstileTokenSchema,
});

export const ReauthRequestSchema = z.strictObject({
  password: z.string().min(1).max(512).optional(),
  totp: TotpCodeSchema.optional(),
  proof: z.string().min(1).max(256).optional(),
}).refine(
  (v) => Boolean(v.password || v.totp || v.proof),
  "至少提供一种再认证凭据",
);

export const AuthChallengeRequestSchema = z.strictObject({
  challengeId: z.string().min(1).max(256),
  totp: TotpCodeSchema.optional(),
  recoveryCode: RecoveryCodeSchema.optional(),
}).refine(
  (v) => Boolean(v.totp) !== Boolean(v.recoveryCode),
  "请提供 TOTP 或恢复码中的一种",
);

export const OAuthStartParamsSchema = z.strictObject({
  provider: AuthProviderSchema,
});

export const OAuthStartRequestSchema = z.strictObject({
  intent: z.enum(["login", "link", "reauth"]),
  returnTo: SafeLocalPathSchema.optional(),
});

export const OAuthCallbackQuerySchema = z.strictObject({
  state: z.string().min(8).max(256),
  code: z.string().min(1).max(2048).optional(),
  error: z.string().min(1).max(128).optional(),
});

export const GoogleOneTapRequestSchema = z.strictObject({
  challengeId: z.string().min(1).max(256),
  credential: z.string().min(16).max(4096),
});

export const PendingEmailRequestSchema = z.strictObject({
  email: EmailInputSchema,
});

export const CompleteSignupRequestSchema = z.strictObject({
  username: UsernameSchema,
  password: PasswordInputSchema.optional(),
  invite: z.string().trim().min(4).max(64).optional(),
  policyIds: DecimalIdListSchema.min(1),
  policyRevision: z.number().int().min(1),
  accept: z.literal(true),
  privacyRead: z.literal(true),
  turnstile: TurnstileTokenSchema,
});

export const ForgotPasswordRequestSchema = z.strictObject({
  email: EmailInputSchema,
  turnstile: TurnstileTokenSchema,
});

export const ResetPasswordRequestSchema = z.strictObject({
  token: TokenStringSchema,
  password: PasswordInputSchema,
});

export const ChangePasswordRequestSchema = z.strictObject({
  password: PasswordInputSchema,
  token: TokenStringSchema.optional(),
});

export const ChangeEmailRequestSchema = z.strictObject({
  email: EmailInputSchema,
});

export const ConfirmEmailChangeRequestSchema = z.strictObject({
  token: TokenStringSchema,
});

export const LinkIdentityRequestSchema = z.strictObject({
  challengeId: z.string().min(1).max(256),
});

export const MfaConfirmRequestSchema = z.strictObject({
  challengeId: z.string().min(1).max(256),
  totp: TotpCodeSchema,
});

export const SessionsQuerySchema = z.strictObject({
  page: PageNumberSchema.optional(),
});
