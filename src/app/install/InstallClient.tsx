"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

interface InstallClientProps {
  initialInstalled: boolean;
  installedAt: string | null;
}

interface EnrollmentData {
  challengeId: string;
  secret: string;
  otpauthUrl: string;
  qrCodeDataUrl: string;
}

interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: {
    code?: string;
    message?: string;
    requestId?: string;
  };
}

function extractTokenFromHash(hash: string): string {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return "";
  const params = new URLSearchParams(raw);
  const direct = params.get("token");
  if (direct) return direct.trim();
  return "";
}

export function InstallClient({ initialInstalled, installedAt }: InstallClientProps) {
  const [step, setStep] = useState<"locked" | "token" | "enroll" | "done">(
    initialInstalled ? "locked" : "token",
  );
  const [token, setToken] = useState("");
  const [tokenClearedFromHash, setTokenClearedFromHash] = useState(false);
  const [enrollment, setEnrollment] = useState<EnrollmentData | null>(null);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (initialInstalled) return;
    const extracted = extractTokenFromHash(window.location.hash);
    if (!extracted) return;

    // 立即清除 URL fragment 中的一次性认领令牌，避免留在浏览器历史或 Referer 中
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.search}`,
    );

    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setToken(extracted);
      setTokenClearedFromHash(true);
    });
    return () => {
      active = false;
    };
  }, [initialInstalled]);

  async function handleEnrollSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    const trimmed = token.trim();
    if (trimmed.length < 16) {
      setErrorMessage("请粘贴邮件中收到的有效一次性认领令牌。");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/install/enroll", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token: trimmed }),
      });
      const json = (await response.json()) as ApiResponse<EnrollmentData>;
      if (!response.ok || !json.ok || !json.data) {
        setErrorMessage(
          json.error?.message ?? "认领令牌校验失败，请确认链接未过期且未被使用。",
        );
        return;
      }
      setEnrollment(json.data);
      setStep("enroll");
    } catch {
      setErrorMessage("网络异常，未能连接安装接口，请稍后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleClaimSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    if (!enrollment) {
      setErrorMessage("二步配对会话已丢失，请返回上一步重新验证令牌。");
      setStep("token");
      return;
    }

    const normalizedLen = [...password.normalize("NFC")].length;
    if (normalizedLen < 15 || normalizedLen > 128) {
      setErrorMessage("密码长度须在 15–128 个字符之间（允许空格）。");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage("两次输入的密码不一致。");
      return;
    }
    if (!/^\d{6}$/.test(totp.trim())) {
      setErrorMessage("请输入验证器生成的 6 位数字验证码。");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/install/claim", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          token: token.trim(),
          challengeId: enrollment.challengeId,
          password,
          totp: totp.trim(),
        }),
      });
      const json = (await response.json()) as ApiResponse<{ recoveryCodes: string[] }>;
      if (!response.ok || !json.ok || !json.data) {
        setErrorMessage(json.error?.message ?? "完成认领失败，请核对信息后重试。");
        return;
      }

      setRecoveryCodes(json.data.recoveryCodes);
      setPassword("");
      setConfirmPassword("");
      setTotp("");
      setToken("");
      setStep("done");
    } catch {
      setErrorMessage("网络异常，未能完成认领，请确认后重试。");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopyRecoveryCodes() {
    try {
      await navigator.clipboard.writeText(recoveryCodes.join("\n"));
      setCopiedCodes(true);
    } catch {
      setErrorMessage("浏览器未能访问剪贴板，请手动复制保存恢复码。");
    }
  }

  if (step === "locked") {
    return (
      <section className="space-y-4">
        <div
          role="status"
          className="rounded-md border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200"
        >
          <p className="font-medium text-slate-900 dark:text-slate-100">
            站点已完成初始化并持久锁定
          </p>
          <p className="mt-1">
            为防止重复认领，安装入口已关闭。如需管理站点，请使用已绑定的管理员账号与二步验证登录。
          </p>
          {installedAt ? (
            <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
              锁定时间：{installedAt}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/login"
            className="inline-flex items-center justify-center rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
          >
            前往登录
          </Link>
          <Link
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            返回首页
          </Link>
        </div>
      </section>
    );
  }

  if (step === "done") {
    return (
      <section className="space-y-5">
        <div
          role="status"
          className="rounded-md border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
        >
          <p className="font-medium">站点所有者账号已创建，安装已持久锁定。</p>
          <p className="mt-1">
            以下 10 枚单次恢复码<strong>仅在当前页面展示一次</strong>，关闭后无法再次查看。请立即离线妥善保存。
          </p>
        </div>

        <ol
          aria-label="单次恢复码列表"
          className="grid grid-cols-1 gap-2 rounded-md border border-slate-200 bg-slate-50 p-4 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 sm:grid-cols-2"
        >
          {recoveryCodes.map((code) => (
            <li
              key={code}
              className="rounded border border-slate-200 bg-white px-3 py-2 text-center tracking-wider dark:border-slate-800 dark:bg-slate-900"
            >
              {code}
            </li>
          ))}
        </ol>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={handleCopyRecoveryCodes}
            className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            {copiedCodes ? "已复制全部恢复码" : "复制全部恢复码"}
          </button>
          <Link
            href="/login"
            className="inline-flex items-center justify-center rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
          >
            我已保存，前往登录
          </Link>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {errorMessage ? (
        <div
          role="alert"
          className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
        >
          {errorMessage}
        </div>
      ) : null}

      {step === "token" ? (
        <form onSubmit={handleEnrollSubmit} className="space-y-4">
          {tokenClearedFromHash ? (
            <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
              已从地址栏片段安全读取认领令牌并清理地址历史，请点击下方按钮生成二步验证配对信息。
            </p>
          ) : null}

          <div>
            <label
              htmlFor="claim-token"
              className="block text-sm font-medium text-slate-800 dark:text-slate-200"
            >
              一次性认领令牌
            </label>
            <input
              id="claim-token"
              name="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="请粘贴邮件中认领链接末尾的令牌"
              className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus:border-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-400/30 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              如未收到邮件，可在宿主终端执行{" "}
              <code className="font-mono">pnpm site:claim --reissue</code>{" "}
              作废旧令牌并重发。
            </p>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 sm:w-auto"
          >
            {submitting ? "正在校验令牌…" : "校验令牌并配对二步验证"}
          </button>
        </form>
      ) : null}

      {step === "enroll" && enrollment ? (
        <form onSubmit={handleClaimSubmit} className="space-y-5">
          <div className="rounded-md border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/40">
            <h2 className="text-sm font-medium text-slate-900 dark:text-slate-100">
              第一步：使用验证器应用扫描二维码或手动输入密钥
            </h2>
            <div className="mt-3 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={enrollment.qrCodeDataUrl}
                alt="二步验证 TOTP 二维码"
                width={168}
                height={168}
                className="rounded border border-slate-200 bg-white p-1"
              />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  无法扫码时，请在验证器中手动添加此 Base32 密钥：
                </p>
                <code className="block break-all rounded border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100">
                  {enrollment.secret}
                </code>
              </div>
            </div>
          </div>

          <div className="space-y-4">
            <div>
              <label
                htmlFor="owner-password"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                管理员密码（至少 15 个字符，支持空格与短语）
              </label>
              <input
                id="owner-password"
                name="password"
                type="password"
                autoComplete="new-password"
                required
                minLength={15}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus:border-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-400/30 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="owner-password-confirm"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                确认管理员密码
              </label>
              <input
                id="owner-password-confirm"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={15}
                maxLength={128}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus:border-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-400/30 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="owner-totp"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                6 位动态验证码
              </label>
              <input
                id="owner-totp"
                name="totp"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                autoComplete="one-time-code"
                required
                maxLength={6}
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000000"
                className="mt-1.5 block w-full max-w-[12rem] rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-base tracking-widest text-slate-900 focus:border-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-400/30 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
            >
              {submitting ? "正在完成初始化…" : "完成认领并锁定安装"}
            </button>
            <button
              type="button"
              onClick={() => {
                setEnrollment(null);
                setErrorMessage(null);
                setStep("token");
              }}
              className="inline-flex items-center justify-center rounded-md border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              返回上一步
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
