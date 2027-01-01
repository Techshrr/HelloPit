"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  ClipboardCheck,
  KeyRound,
  Mail,
  Monitor,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unlink,
} from "lucide-react";
import type { UserRole } from "@/contracts/auth";
import type { SessionListItem } from "@/modules/account/sessions";
import type { UserSecuritySummary } from "@/modules/identity/account-security";
import type { MailDeliveryKind } from "@/modules/mail/delivery-status";
import { OAuthButtons, triggerOneTapLogoutCooldown } from "@/ui/auth";
import { clearCsrfCache, syncCsrfCache } from "@/ui/forum/api-client";
import { Badge, Button, Field, Input } from "@/ui/primitives";

interface SecurityClientProps {
  initialSecurity: UserSecuritySummary;
  initialSessions: SessionListItem[];
  userRole: UserRole;
  emailMasked: string;
  emailVerified: boolean;
  recentlyElevated: boolean;
  mailDeliveryKind: MailDeliveryKind;
  mailDeliveryMessage: string;
  googleEnabled: boolean;
  githubEnabled: boolean;
  reauthHint?: "mfa" | "verified";
  linkedHint?: "google" | "github";
  errorHint?: string;
}

const ERROR_HINT_MESSAGES: Record<string, string> = {
  oauth_cancelled: "已取消第三方授权操作。",
  identity_conflict: "该第三方身份已绑定其他账号，不可重复绑定或转移。",
  oauth_failed: "第三方验证未完成，请稍后重试。",
};

export function SecurityClient({
  initialSecurity,
  initialSessions,
  userRole,
  emailMasked,
  emailVerified,
  recentlyElevated,
  mailDeliveryKind,
  mailDeliveryMessage,
  googleEnabled,
  githubEnabled,
  reauthHint,
  linkedHint,
  errorHint,
}: SecurityClientProps) {
  const router = useRouter();
  const [security, setSecurity] = React.useState(initialSecurity);
  const [sessions, setSessions] = React.useState(initialSessions);
  const [elevated, setElevated] = React.useState(recentlyElevated);
  const [csrf, setCsrf] = React.useState("");
  const [statusMessage, setStatusMessage] = React.useState<string | null>(
    reauthHint === "verified"
      ? "已完成近期身份验证（5 分钟内有效）。"
      : linkedHint
        ? `已成功绑定 ${linkedHint === "google" ? "Google" : "GitHub"} 账号。`
        : null,
  );
  const [errorMessage, setErrorMessage] = React.useState<string | null>(
    errorHint ? (ERROR_HINT_MESSAGES[errorHint] ?? "操作未完成，请重试。") : null,
  );
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  // 近期再认证表单
  const [reauthPassword, setReauthPassword] = React.useState("");
  const [reauthTotp, setReauthTotp] = React.useState("");

  // 改密表单
  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");

  // 换邮表单
  const [newEmail, setNewEmail] = React.useState("");

  // MFA 首次配对状态
  const [mfaSetup, setMfaSetup] = React.useState<{
    challengeId: string;
    secret: string;
    qrCodeDataUrl: string;
  } | null>(null);
  const [totpCode, setTotpCode] = React.useState("");

  // MFA 无缝重绑状态
  const [mfaRotateSetup, setMfaRotateSetup] = React.useState<{
    challengeId: string;
    secret: string;
    qrCodeDataUrl: string;
    expiresAt?: string;
  } | null>(null);
  const [rotateTotpCode, setRotateTotpCode] = React.useState("");
  const [rotatedReloginNotice, setRotatedReloginNotice] = React.useState(false);

  // 重新生成恢复码表单状态
  const [showRegenCodesForm, setShowRegenCodesForm] = React.useState(false);
  const [regenTotpCode, setRegenTotpCode] = React.useState("");

  // 一次性恢复码展示
  const [recoveryCodes, setRecoveryCodes] = React.useState<string[] | null>(null);

  const refreshSessionsAndCsrf = React.useCallback(async () => {
    try {
      const res = await fetch("/api/account/sessions", {
        credentials: "same-origin",
        cache: "no-store",
      });
      const token = res.headers.get("X-CSRF-Token");
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { items?: SessionListItem[] };
      };
      if (token) {
        setCsrf(token);
        syncCsrfCache(token);
      }
      if (json.ok && Array.isArray(json.data?.items)) {
        setSessions(json.data.items);
      }
    } catch {
      // 保留当前状态
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    fetch("/api/account/sessions", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        const token = res.headers.get("X-CSRF-Token");
        const json = (await res.json()) as {
          ok?: boolean;
          data?: { items?: SessionListItem[] };
        };
        if (!active) return;
        if (token) {
          setCsrf(token);
          syncCsrfCache(token);
        }
        if (json.ok && Array.isArray(json.data?.items)) {
          setSessions(json.data.items);
        }
      })
      .catch(() => {
        // 保留当前状态
      });
    return () => {
      active = false;
    };
  }, []);

  const linkedGoogle = security.identities.some((i) => i.provider === "google");
  const linkedGitHub = security.identities.some((i) => i.provider === "github");
  const totalCredentials = (security.hasPassword ? 1 : 0) + security.identities.length;

  async function handleReauth(e: React.FormEvent) {
    e.preventDefault();
    if (busyKey) return;
    setBusyKey("reauth");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const payload: Record<string, string> = {};
      if (reauthPassword) payload.password = reauthPassword;
      if (reauthTotp.trim()) payload.totp = reauthTotp.trim();
      const res = await fetch("/api/auth/reauth", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "身份再认证失败，请核对凭据");
      }
      setElevated(true);
      setReauthPassword("");
      setReauthTotp("");
      clearCsrfCache();
      await refreshSessionsAndCsrf();
      setStatusMessage("近期认证已完成，5 分钟内可执行敏感安全操作。");
      const returnTo =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("returnTo")
          : null;
      if (
        returnTo &&
        returnTo.startsWith("/") &&
        !returnTo.startsWith("//") &&
        !returnTo.startsWith("/\\")
      ) {
        router.push(returnTo);
      } else {
        router.refresh();
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "身份再认证失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handlePasswordSetup() {
    if (busyKey) return;
    setBusyKey("pw-setup");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/password/setup", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: "{}",
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { message?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "发送设密确认邮件失败");
      }
      setStatusMessage(
        json.data?.message || "已向你的邮箱发送首次设密确认链接，请查收并前往确认页完成设置。",
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "发送失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handlePasswordChange(e: React.FormEvent) {
    e.preventDefault();
    if (busyKey) return;
    if (newPassword !== confirmPassword) {
      setErrorMessage("两次输入的新密码不一致。");
      return;
    }
    setBusyKey("pw-change");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/password/change", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ password: newPassword }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "修改密码失败");
      }
      triggerOneTapLogoutCooldown();
      router.push("/login");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "修改密码失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleEmailChange(e: React.FormEvent) {
    e.preventDefault();
    if (busyKey) return;
    setBusyKey("email-change");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/email/change", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ email: newEmail.trim() }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { message?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "发起换邮请求失败");
      }
      setNewEmail("");
      setStatusMessage(
        json.data?.message || "若该新邮箱可用，已发送 30 分钟确认链接，并已向旧邮箱发送提醒。",
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "换邮请求失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUnlink(provider: "google" | "github") {
    if (busyKey) return;
    setBusyKey(`unlink-${provider}`);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/auth/identities/${provider}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: {
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "解绑失败，请确认已完成近期验证");
      }
      setSecurity((prev) => ({
        ...prev,
        identities: prev.identities.filter((i) => i.provider !== provider),
      }));
      setStatusMessage(`已解绑 ${provider === "google" ? "Google" : "GitHub"} 账号。`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "解绑失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMfaEnroll() {
    if (busyKey) return;
    setBusyKey("mfa-enroll");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/mfa/enroll", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: "{}",
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { challengeId: string; secret: string; qrCodeDataUrl: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message || "发起二步验证配对失败");
      }
      setMfaSetup(json.data);
      setTotpCode("");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "发起配对失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMfaConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!mfaSetup || busyKey) return;
    setBusyKey("mfa-confirm");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/mfa/confirm", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          challengeId: mfaSetup.challengeId,
          totp: totpCode.trim(),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { recoveryCodes: string[] };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message || "验证码校验失败，请重试");
      }
      setSecurity((prev) => ({ ...prev, mfaEnabled: true }));
      setMfaSetup(null);
      setRecoveryCodes(json.data.recoveryCodes);
      setRotatedReloginNotice(false);
      setStatusMessage("二步验证已启用，请妥善保存下方一次性恢复码。");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "确认失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMfaRotateStart() {
    if (busyKey) return;
    setBusyKey("mfa-rotate-start");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/mfa/rotate", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: "{}",
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { challengeId: string; secret: string; qrCodeDataUrl: string; expiresAt?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message || "发起重新绑定验证器失败，请先完成近期认证");
      }
      setMfaRotateSetup(json.data);
      setRotateTotpCode("");
      setShowRegenCodesForm(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "发起重新绑定失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMfaRotateConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!mfaRotateSetup || busyKey) return;
    setBusyKey("mfa-rotate-confirm");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/mfa/rotate/confirm", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({
          challengeId: mfaRotateSetup.challengeId,
          totp: rotateTotpCode.trim(),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { recoveryCodes: string[]; revokedSessions?: number; requiresRelogin?: boolean };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message || "新验证器动态验证码校验失败，原验证器未被修改");
      }
      setMfaRotateSetup(null);
      setRotateTotpCode("");
      setRecoveryCodes(json.data.recoveryCodes);
      setRotatedReloginNotice(true);
      setSessions([]);
      clearCsrfCache();
      triggerOneTapLogoutCooldown();
      setStatusMessage(
        "已无缝更换二步验证器、重生成 10 枚新恢复码并撤销全部旧设备会话。请先离线抄录下方恢复码，再使用新验证器重新登录。",
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "确认重绑失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRegenerateRecoveryCodes(e: React.FormEvent) {
    e.preventDefault();
    if (busyKey) return;
    setBusyKey("mfa-regen-codes");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/mfa/recovery-codes", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: JSON.stringify({ totp: regenTotpCode.trim() }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { recoveryCodes: string[] };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message || "重新生成恢复码失败，请核对当前动态验证码");
      }
      setRegenTotpCode("");
      setShowRegenCodesForm(false);
      setRecoveryCodes(json.data.recoveryCodes);
      setRotatedReloginNotice(false);
      setStatusMessage("已重新生成 10 枚单次恢复码（旧恢复码已全部失效），请立即离线保存。");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "重新生成恢复码失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleMfaDisable() {
    if (busyKey) return;
    setBusyKey("mfa-disable");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/mfa", {
        method: "DELETE",
        credentials: "same-origin",
        headers: {
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "关闭二步验证失败");
      }
      setSecurity((prev) => ({ ...prev, mfaEnabled: false }));
      setRecoveryCodes(null);
      setMfaRotateSetup(null);
      setShowRegenCodesForm(false);
      setStatusMessage("已关闭二步验证。");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "关闭失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRevokeSession(id: string, isCurrent: boolean) {
    if (busyKey) return;
    setBusyKey(`sess-${id}`);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/account/sessions/${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: {
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "退出设备失败");
      }
      if (isCurrent) {
        triggerOneTapLogoutCooldown();
        router.push("/login");
        return;
      }
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setStatusMessage("已退出指定设备。");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRevokeAll() {
    if (busyKey) return;
    setBusyKey("revoke-all");
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/account/sessions/revoke-all", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(csrf ? { "X-CSRF-Token": csrf } : {}),
        },
        body: "{}",
      });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message || "撤销全部设备失败");
      }
      triggerOneTapLogoutCooldown();
      router.push("/login");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "撤销失败");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* 站长正式交接检查清单（仅 owner 角色可见） */}
      {userRole === "owner" ? (
        <section
          aria-labelledby="owner-handover-heading"
          className="of-panel border-[var(--accent)] bg-[var(--surface)] p-5 sm:p-6"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClipboardCheck className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <h2
                id="owner-handover-heading"
                className="m-0 text-[16px] font-semibold text-[var(--text)]"
              >
                站长正式交接检查清单
              </h2>
            </div>
            <Badge tone="accent">所有者（Owner）专属</Badge>
          </div>
          <p className="m-0 mb-3 text-[13px] leading-5 text-[var(--muted)]">
            正式交接站点所有权或从初始化凭据切换为个人正式凭据时，请按顺序完成以下全部步骤，确保旧凭据与旧设备会话完全作废且全程留痕。
          </p>

          {mailDeliveryKind !== "real_smtp" ? (
            <div className="mb-3 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[12px] leading-5 text-[var(--warn-text)]">
              邮件状态提示：{mailDeliveryMessage} 更换正式站长邮箱前请先在后台集成设置确认外部 SMTP 已就绪。
            </div>
          ) : null}

          <ol className="m-0 space-y-2.5 pl-5 text-[13px] leading-5 text-[var(--text)]">
            <li>
              <div className="flex flex-wrap items-center gap-2">
                <a href="#security-reauth" className="font-medium text-[var(--link)] hover:underline">
                  步骤 1：完成 5 分钟内近期身份认证
                </a>
                {elevated ? (
                  <Badge tone="accent">已解锁</Badge>
                ) : (
                  <Badge tone="warn">待验证</Badge>
                )}
              </div>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                解锁所有高危安全变更接口（换邮、改密、MFA 重绑、恢复码重生成与全端撤销）。
              </p>
            </li>
            <li>
              <a href="#security-email" className="font-medium text-[var(--link)] hover:underline">
                步骤 2：更换并验证正式站长邮箱
              </a>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                当前邮箱：{emailMasked}（{emailVerified ? "已验证" : "待验证"}）。提交新邮箱并点击确认邮件完成切换。
              </p>
            </li>
            <li>
              <a href="#security-password" className="font-medium text-[var(--link)] hover:underline">
                步骤 3：修改站长登录密码
              </a>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                使用仅由正式站长掌握的 15 位以上高熵密码；修改后会自动撤销全部旧会话，请使用新密码登录继续后续步骤。
              </p>
            </li>
            <li>
              <a href="#security-mfa" className="font-medium text-[var(--link)] hover:underline">
                步骤 4：无缝重绑个人 MFA 验证器
              </a>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                无需关闭二步验证即可直接扫描新二维码并确认替换；确认时同步替换恢复码并撤销旧会话，中途取消零风险。
              </p>
            </li>
            <li>
              <a href="#security-mfa" className="font-medium text-[var(--link)] hover:underline">
                步骤 5：重新生成并离线保存 10 枚恢复码
              </a>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                确认全部 10 枚恢复码已存入离线密码管理器或安全保管介质，旧恢复码已失效。
              </p>
            </li>
            <li>
              <a href="#security-sessions" className="font-medium text-[var(--link)] hover:underline">
                步骤 6：撤销全部旧设备会话并重新登录核验 /admin 权限
              </a>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                使用新邮箱、新密码与新验证器重新登录，确认可正常进入管理后台并核对交接审计留痕。
              </p>
            </li>
          </ol>

          <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[var(--border)] pt-3 text-[13px]">
            <Link
              href="/admin"
              className="font-medium text-[var(--link)] no-underline hover:underline"
            >
              前往管理后台 /admin
            </Link>
            <Link
              href="/admin/audit"
              className="font-medium text-[var(--link)] no-underline hover:underline"
            >
              查看安全审计日志 /admin/audit
            </Link>
          </div>
        </section>
      ) : null}

      <div id="security-reauth">
        {!elevated ? (
          <section className="of-panel bg-[var(--accent-soft)] p-5">
            <div className="mb-3 flex items-start gap-2.5 text-[13px] text-[var(--accent-text)]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="m-0 font-medium">
                  {reauthHint === "mfa"
                    ? "第三方身份已确认，请再输入 6 位动态验证码以完成近期认证。"
                    : "修改密码、更换邮箱、绑定/解绑第三方身份、配置/重绑二步验证、重生成恢复码及全端撤销需要 5 分钟内完成近期认证。"}
                </p>
              </div>
            </div>

            <form onSubmit={(e) => void handleReauth(e)} className="flex max-w-[420px] flex-col gap-3">
              {security.hasPassword && reauthHint !== "mfa" ? (
                <Field id="reauth-password" label="当前密码">
                  {(props) => (
                    <Input
                      {...props}
                      type="password"
                      autoComplete="current-password"
                      value={reauthPassword}
                      onChange={(e) => setReauthPassword(e.target.value)}
                    />
                  )}
                </Field>
              ) : null}

              {security.mfaEnabled ? (
                <Field id="reauth-totp" label="二步动态验证码（6 位）">
                  {(props) => (
                    <Input
                      {...props}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={reauthTotp}
                      onChange={(e) => setReauthTotp(e.target.value)}
                    />
                  )}
                </Field>
              ) : null}

              {security.hasPassword || security.mfaEnabled ? (
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={busyKey === "reauth"}
                  loadingLabel="正在验证…"
                >
                  {reauthHint === "mfa" ? "确认动态验证码" : "验证并解锁 5 分钟"}
                </Button>
              ) : null}
            </form>

            {((linkedGoogle && googleEnabled) || (linkedGitHub && githubEnabled)) &&
            reauthHint !== "mfa" ? (
              <div className="mt-3 max-w-[320px]">
                <OAuthButtons
                  googleEnabled={linkedGoogle && googleEnabled}
                  githubEnabled={linkedGitHub && githubEnabled}
                  intent="reauth"
                  mode="security"
                  returnTo="/settings/security"
                  csrfToken={csrf || undefined}
                  onError={(msg) => setErrorMessage(msg)}
                />
              </div>
            ) : null}
          </section>
        ) : (
          <div
            role="status"
            className="of-panel flex items-center gap-2 px-4 py-3 text-[13px] text-[var(--accent-text)]"
          >
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>当前会话已完成近期身份验证（5 分钟内有效），可执行敏感安全操作。</span>
          </div>
        )}
      </div>

      {statusMessage ? (
        <p role="status" aria-live="polite" className="m-0 text-[13px] text-[var(--accent-text)]">
          {statusMessage}
        </p>
      ) : null}
      {errorMessage ? (
        <p role="alert" className="m-0 text-[13px] text-[var(--danger)]">
          {errorMessage}
        </p>
      ) : null}

      {/* 邮箱与更换邮箱 */}
      <section id="security-email" className="of-panel p-5 sm:p-6">
        <div className="mb-3 flex items-center gap-2">
          <Mail className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
          <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">邮箱与更换</h2>
        </div>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-[14px]">
          <span className="text-[var(--muted)]">当前绑定邮箱</span>
          <span className="flex items-center gap-2 tabular-nums text-[var(--text)]">
            {emailMasked}
            <Badge tone={emailVerified ? "accent" : "neutral"}>
              {emailVerified ? "已验证" : "待验证"}
            </Badge>
          </span>
        </div>
        <form onSubmit={(e) => void handleEmailChange(e)} className="flex max-w-[420px] flex-col gap-3">
          <Field
            id="change-email-input"
            label="新邮箱地址"
            hint="需近期认证；提交后会向新地址发 30 分钟确认链接，并提醒旧地址"
          >
            {(props) => (
              <Input
                {...props}
                type="email"
                autoComplete="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
              />
            )}
          </Field>
          <div>
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              loading={busyKey === "email-change"}
              loadingLabel="正在发送…"
            >
              申请更换邮箱
            </Button>
          </div>
        </form>
      </section>

      {/* 本地密码设置 / 修改 */}
      <section id="security-password" className="of-panel p-5 sm:p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">本地密码</h2>
          </div>
          <Badge tone={security.hasPassword ? "accent" : "neutral"}>
            {security.hasPassword ? "已设置" : "未设置"}
          </Badge>
        </div>

        {security.hasPassword ? (
          <form onSubmit={(e) => void handlePasswordChange(e)} className="flex max-w-[420px] flex-col gap-3">
            <Field
              id="new-password-input"
              label="新密码"
              hint="15–128 个字符，允许空格，完成后需重新登录"
              required
            >
              {(props) => (
                <Input
                  {...props}
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              )}
            </Field>
            <Field id="confirm-password-input" label="确认新密码" required>
              {(props) => (
                <Input
                  {...props}
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              )}
            </Field>
            <div>
              <Button
                type="submit"
                variant="secondary"
                size="sm"
                loading={busyKey === "pw-change"}
                loadingLabel="正在更新…"
              >
                更新密码并重新登录
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="m-0 text-[13px] text-[var(--muted)]">
              当前为纯第三方登录账号。增设本地密码须先完成近期认证，再通过站内邮箱确认链接提交新密码。
            </p>
            <div>
              <Button
                variant="secondary"
                size="sm"
                loading={busyKey === "pw-setup"}
                loadingLabel="正在发送…"
                onClick={() => void handlePasswordSetup()}
              >
                发送首次设密确认邮件
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* 第三方账号绑定 */}
      <section className="of-panel p-5 sm:p-6">
        <h2 className="m-0 mb-3 text-[16px] font-semibold text-[var(--text)]">第三方登录方式</h2>
        <p className="m-0 mb-4 text-[13px] text-[var(--muted)]">
          必须至少保留一种有效登录凭据（本地密码或一个已绑定第三方身份），不允许解绑最后一种。
        </p>

        <div className="flex flex-col divide-y divide-[var(--border)] rounded-[var(--radius-control)] border border-[var(--border)]">
          {(["google", "github"] as const).map((provider) => {
            const linked = provider === "google" ? linkedGoogle : linkedGitHub;
            const enabled = provider === "google" ? googleEnabled : githubEnabled;
            const label = provider === "google" ? "Google" : "GitHub";
            const canUnlink = linked && totalCredentials > 1;
            return (
              <div key={provider} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="flex items-center gap-2.5">
                  <span className="text-[14px] font-medium text-[var(--text)]">{label}</span>
                  <Badge tone={linked ? "accent" : "neutral"}>
                    {linked ? "已绑定" : "未绑定"}
                  </Badge>
                </div>
                {linked ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!canUnlink}
                    loading={busyKey === `unlink-${provider}`}
                    title={!canUnlink ? "不能解绑最后一种有效登录方式" : undefined}
                    onClick={() => void handleUnlink(provider)}
                  >
                    <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                    解绑
                  </Button>
                ) : enabled ? (
                  <div className="w-[180px]">
                    <OAuthButtons
                      googleEnabled={provider === "google"}
                      githubEnabled={provider === "github"}
                      intent="link"
                      mode="security"
                      returnTo="/settings/security"
                      csrfToken={csrf || undefined}
                      onError={(msg) => setErrorMessage(msg)}
                    />
                  </div>
                ) : (
                  <span className="text-[12px] text-[var(--muted)]">站点未启用</span>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 二步验证（TOTP）：启用、无缝重绑、重新生成恢复码 */}
      <section id="security-mfa" className="of-panel p-5 sm:p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">二步验证（TOTP）</h2>
          </div>
          <Badge tone={security.mfaEnabled ? "accent" : "neutral"}>
            {security.mfaEnabled ? "已启用" : "未启用"}
          </Badge>
        </div>

        {security.mfaMandatory ? (
          <p className="m-0 mb-3 text-[13px] text-[var(--muted)]">
            管理角色必须保持二步验证开启，不可关闭；如需更换验证器设备或交接，请使用下方「重新绑定验证器（无缝替换）」。
          </p>
        ) : null}

        {recoveryCodes ? (
          <div className="mb-4 rounded-[var(--radius-control)] border border-[var(--mod-border)] bg-[var(--canvas)] p-4">
            <div className="mb-2 flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]" aria-hidden="true" />
              <p className="m-0 text-[13px] font-medium text-[var(--text)]">
                请立即离线保存以下 10 枚单次恢复码（仅展示这一次，旧恢复码已全部作废）：
              </p>
            </div>
            <ul className="m-0 grid list-none grid-cols-1 gap-1.5 p-0 font-mono text-[13px] text-[var(--text)] sm:grid-cols-2 tabular-nums">
              {recoveryCodes.map((code) => (
                <li
                  key={code}
                  className="rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1"
                >
                  {code}
                </li>
              ))}
            </ul>
            {rotatedReloginNotice ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                <span className="text-[12px] text-[var(--muted)]">
                  全部旧设备会话已撤销。确认保存好以上恢复码后，请使用新验证器重新登录。
                </span>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => router.push("/login?returnTo=/admin")}
                >
                  我已保存恢复码，前往重新登录
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {mfaSetup ? (
          <form onSubmit={(e) => void handleMfaConfirm(e)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={mfaSetup.qrCodeDataUrl}
                alt="二步验证配对二维码"
                className="h-40 w-40 rounded border border-[var(--border)] bg-white p-1"
              />
              <div className="min-w-0 text-[13px] text-[var(--muted)]">
                <p className="m-0 mb-1">使用验证器 App 扫描二维码，或手动输入密钥：</p>
                <code className="break-all rounded bg-[var(--canvas)] px-2 py-1 text-[var(--text)]">
                  {mfaSetup.secret}
                </code>
              </div>
            </div>
            <div className="max-w-[260px]">
              <Field id="mfa-totp-code" label="输入 6 位动态验证码" required>
                {(props) => (
                  <Input
                    {...props}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" loading={busyKey === "mfa-confirm"}>
                确认启用
              </Button>
              <Button type="button" variant="ghost" onClick={() => setMfaSetup(null)}>
                取消
              </Button>
            </div>
          </form>
        ) : mfaRotateSetup ? (
          <form
            onSubmit={(e) => void handleMfaRotateConfirm(e)}
            className="flex flex-col gap-4 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-4"
          >
            <p className="m-0 text-[13px] text-[var(--text)]">
              <strong>重新绑定验证器（无缝替换）</strong>：在输入新验证器 6 位动态码并确认前，原验证器始终保持有效，中途取消零风险。确认后将原子替换密钥、重生成 10 枚新恢复码并撤销全部旧设备会话。
            </p>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={mfaRotateSetup.qrCodeDataUrl}
                alt="新二步验证器配对二维码"
                className="h-40 w-40 rounded border border-[var(--border)] bg-white p-1"
              />
              <div className="min-w-0 text-[13px] text-[var(--muted)]">
                <p className="m-0 mb-1">请使用新验证器 App 扫描此二维码，或手动输入新密钥：</p>
                <code className="break-all rounded bg-[var(--surface)] px-2 py-1 text-[var(--text)]">
                  {mfaRotateSetup.secret}
                </code>
              </div>
            </div>
            <div className="max-w-[280px]">
              <Field id="mfa-rotate-totp" label="输入新验证器的 6 位动态验证码" required>
                {(props) => (
                  <Input
                    {...props}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={rotateTotpCode}
                    onChange={(e) => setRotateTotpCode(e.target.value)}
                    placeholder="000000"
                  />
                )}
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                variant="primary"
                loading={busyKey === "mfa-rotate-confirm"}
              >
                确认无缝替换验证器
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setMfaRotateSetup(null);
                  setRotateTotpCode("");
                }}
              >
                取消（保留原验证器）
              </Button>
            </div>
          </form>
        ) : security.mfaEnabled ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={busyKey === "mfa-rotate-start"}
                onClick={() => void handleMfaRotateStart()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                重新绑定验证器（无缝替换）
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowRegenCodesForm((v) => !v)}
              >
                重新生成 10 枚恢复码
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                disabled={security.mfaMandatory}
                title={security.mfaMandatory ? "管理角色不可关闭二步验证" : undefined}
                loading={busyKey === "mfa-disable"}
                onClick={() => void handleMfaDisable()}
              >
                关闭二步验证
              </Button>
            </div>

            {showRegenCodesForm ? (
              <form
                onSubmit={(e) => void handleRegenerateRecoveryCodes(e)}
                className="flex max-w-[360px] flex-col gap-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-4"
              >
                <p className="m-0 text-[12px] leading-5 text-[var(--muted)]">
                  需处于 5 分钟内近期认证，并输入当前验证器中的 6 位动态验证码。提交后将立即作废全部旧恢复码并生成 10 枚新恢复码。
                </p>
                <Field id="regen-codes-totp" label="当前 6 位动态验证码" required>
                  {(props) => (
                    <Input
                      {...props}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={regenTotpCode}
                      onChange={(e) => setRegenTotpCode(e.target.value)}
                      placeholder="000000"
                    />
                  )}
                </Field>
                <div className="flex gap-2">
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={busyKey === "mfa-regen-codes"}
                  >
                    确认重新生成
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setShowRegenCodesForm(false);
                      setRegenTotpCode("");
                    }}
                  >
                    取消
                  </Button>
                </div>
              </form>
            ) : null}
          </div>
        ) : (
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={busyKey === "mfa-enroll"}
            onClick={() => void handleMfaEnroll()}
          >
            启用二步验证
          </Button>
        )}
      </section>

      {/* 登录设备管理 */}
      <section id="security-sessions" className="of-panel p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Monitor className="h-4 w-4 text-[var(--muted)]" aria-hidden="true" />
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">活跃登录设备</h2>
          </div>
          <Button
            variant="danger"
            size="sm"
            loading={busyKey === "revoke-all"}
            onClick={() => void handleRevokeAll()}
          >
            退出全部设备
          </Button>
        </div>

        <ul className="m-0 list-none divide-y divide-[var(--border)] rounded-[var(--radius-control)] border border-[var(--border)] p-0">
          {sessions.length === 0 ? (
            <li className="px-4 py-4 text-[13px] text-[var(--muted)]">暂无活跃会话记录。</li>
          ) : (
            sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-[14px] font-medium text-[var(--text)]">
                      {s.agentLabel}
                    </span>
                    {s.current ? <Badge tone="accent">当前设备</Badge> : null}
                  </div>
                  <p className="m-0 mt-0.5 text-[12px] text-[var(--muted)] tabular-nums">
                    最近活跃：{s.seenAt.slice(0, 16).replace("T", " ")} · 过期：
                    {s.expiresAt.slice(0, 16).replace("T", " ")}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busyKey === `sess-${s.id}`}
                  onClick={() => void handleRevokeSession(s.id, s.current)}
                >
                  {s.current ? "退出当前" : "踢出"}
                </Button>
              </li>
            ))
          )}
        </ul>
      </section>
    </div>
  );
}
