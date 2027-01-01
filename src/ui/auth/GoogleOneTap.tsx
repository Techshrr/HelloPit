"use client";

import * as React from "react";

export const ONETAP_COOLDOWN_STORAGE_KEY = "of_onetap_cooldown_until";
export const ONETAP_TAB_PROMPTED_KEY = "of_onetap_tab_prompted";
export const ONETAP_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const GIS_SCRIPT_SRC = "https://accounts.google.com/gsi/client";

interface GooglePromptNotification {
  isNotDisplayed?: () => boolean;
  isSkippedMoment?: () => boolean;
  isDismissedMoment?: () => boolean;
  getNotDisplayedReason?: () => string;
  getSkippedReason?: () => string;
  getDismissedReason?: () => string;
}

interface GoogleAccountsIdApi {
  initialize(config: {
    client_id: string;
    nonce: string;
    callback: (response: { credential?: string }) => void;
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
  }): void;
  prompt(callback?: (notification: GooglePromptNotification) => void): void;
  disableAutoSelect?: () => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsIdApi;
      };
    };
  }
}

export function isOneTapInCooldown(nowMs = Date.now()): boolean {
  try {
    const raw = window.localStorage.getItem(ONETAP_COOLDOWN_STORAGE_KEY);
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > nowMs;
  } catch {
    return false;
  }
}

/**
 * 退出登录后调用：禁用 GIS 自动选择并写入 24 小时冷却期（docs/03-auth.md）。
 */
export function triggerOneTapLogoutCooldown(nowMs = Date.now()): void {
  try {
    window.google?.accounts?.id?.disableAutoSelect?.();
  } catch {
    // 外部脚本被拦截或未加载时忽略
  }
  try {
    window.localStorage.setItem(
      ONETAP_COOLDOWN_STORAGE_KEY,
      String(nowMs + ONETAP_COOLDOWN_MS),
    );
  } catch {
    // 隐私模式禁存储时静默降级
  }
}

export interface GoogleOneTapProps {
  clientId: string | null | undefined;
  enabled: boolean;
  isAuthenticated: boolean;
  /** 由父页面传入已获取的 CSRF 令牌，避免并发重复请求 /api/auth/context 覆写 Cookie */
  csrfToken?: string;
  /** 登录完成后的站内回跳路径（仅传查询参数给服务端，仍由服务端 sanitizeReturnTo 二次校验） */
  returnTo?: string;
  onRedirect?: (path: string) => void;
  onError?: (message: string) => void;
  /** 仅用于展示低干扰状态说明（如用户关闭、浏览器拦截或暂不可用） */
  onStatusChange?: (status: "loading" | "ready" | "dismissed" | "unavailable") => void;
}

/**
 * Google One Tap (GIS) 组件（docs/03-auth.md）：
 * - 仅未登录且站点开启 One Tap 且配置 clientId 时加载 `gsi/client`；
 * - 严禁传入已弃用的 `use_fedcm_for_prompt`；
 * - 每标签页最多主动请求一次，尊重 24 小时退出冷却期；
 * - 回调仅以同源 JSON + X-CSRF-Token 提交至 POST /api/auth/google/onetap。
 */
export function GoogleOneTap({
  clientId,
  enabled,
  isAuthenticated,
  csrfToken,
  returnTo = "/",
  onRedirect,
  onError,
  onStatusChange,
}: GoogleOneTapProps) {
  const startedRef = React.useRef(false);
  const safeReturnTo =
    returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//")
      ? returnTo
      : "/";

  React.useEffect(() => {
    if (!enabled || !clientId || isAuthenticated) return;
    if (startedRef.current) return;
    if (typeof window === "undefined") return;
    // 若父组件显式接管 CSRF（csrfToken !== undefined），必须等令牌就绪后再发起 challenge，严禁再发 /api/auth/context
    if (csrfToken !== undefined && !csrfToken.trim()) return;
    if (isOneTapInCooldown()) {
      onStatusChange?.("dismissed");
      return;
    }

    try {
      if (window.sessionStorage.getItem(ONETAP_TAB_PROMPTED_KEY) === "1") {
        return;
      }
      window.sessionStorage.setItem(ONETAP_TAB_PROMPTED_KEY, "1");
    } catch {
      // sessionStorage 不可用时继续但保留 ref 防重入
    }

    startedRef.current = true;
    let cancelled = false;

    async function bootstrap() {
      let challengeData: { challengeId: string; nonce: string; csrf: string };
      try {
        let csrf = csrfToken?.trim() ?? "";
        if (csrfToken === undefined) {
          // 仅在独立挂载且未传入 csrfToken 时自取绑定匿名浏览器的 CSRF 令牌
          const ctxRes = await fetch("/api/auth/context", {
            credentials: "same-origin",
            cache: "no-store",
          });
          const ctxJson = (await ctxRes.json()) as {
            ok?: boolean;
            data?: { csrf?: string };
          };
          csrf = ctxJson.data?.csrf ?? "";
          if (!ctxRes.ok || !ctxJson.ok || !csrf) {
            return;
          }
        }

        const res = await fetch("/api/auth/google/challenge", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf,
          },
          body: "{}",
        });
        const json = (await res.json()) as {
          ok?: boolean;
          data?: { challengeId?: string; nonce?: string };
        };
        if (
          !res.ok ||
          !json.ok ||
          !json.data?.challengeId ||
          !json.data?.nonce
        ) {
          return;
        }
        challengeData = {
          challengeId: json.data.challengeId,
          nonce: json.data.nonce,
          csrf,
        };
      } catch {
        return;
      }

      if (cancelled) return;

      const initAndPrompt = () => {
        if (cancelled) return;
        const gsi = window.google?.accounts?.id;
        if (!gsi || !clientId) return;

        onStatusChange?.("loading");
        gsi.initialize({
          client_id: clientId,
          nonce: challengeData.nonce,
          auto_select: false,
          cancel_on_tap_outside: true,
          callback: (response) => {
            if (!response?.credential) return;
            void (async () => {
              try {
                const endpoint =
                  safeReturnTo !== "/"
                    ? `/api/auth/google/onetap?returnTo=${encodeURIComponent(safeReturnTo)}`
                    : "/api/auth/google/onetap";
                const verifyRes = await fetch(endpoint, {
                  method: "POST",
                  credentials: "same-origin",
                  headers: {
                    "Content-Type": "application/json",
                    "X-CSRF-Token": challengeData.csrf,
                    ...(safeReturnTo !== "/" ? { "X-Return-To": safeReturnTo } : {}),
                  },
                  body: JSON.stringify({
                    challengeId: challengeData.challengeId,
                    credential: response.credential,
                  }),
                });
                const verifyJson = (await verifyRes.json()) as {
                  ok?: boolean;
                  data?: { redirect?: string };
                  error?: { message?: string };
                };
                if (!verifyRes.ok || !verifyJson.ok) {
                  onError?.(verifyJson.error?.message || "Google 快捷登录未完成，请使用下方按钮重试");
                  return;
                }
                const target = verifyJson.data?.redirect || "/";
                if (onRedirect) {
                  onRedirect(target);
                } else {
                  window.location.assign(target);
                }
              } catch {
                onError?.("网络异常，Google 快捷登录未完成");
              }
            })();
          },
        });
        gsi.prompt((notification) => {
          if (cancelled) return;
          if (notification?.isNotDisplayed?.() || notification?.isSkippedMoment?.()) {
            onStatusChange?.("unavailable");
          } else if (notification?.isDismissedMoment?.()) {
            onStatusChange?.("dismissed");
          } else {
            onStatusChange?.("ready");
          }
        });
      };

      if (window.google?.accounts?.id) {
        initAndPrompt();
        return;
      }

      const existingScript = document.querySelector<HTMLScriptElement>(
        `script[src="${GIS_SCRIPT_SRC}"]`,
      );
      if (existingScript) {
        existingScript.addEventListener("load", initAndPrompt, { once: true });
        return;
      }

      const script = document.createElement("script");
      script.src = GIS_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.onload = initAndPrompt;
      script.onerror = () => {
        // 外部脚本被拦截时静默保留普通按钮与邮箱登录
        onStatusChange?.("unavailable");
      };
      document.head.appendChild(script);
    }

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [clientId, csrfToken, enabled, isAuthenticated, onError, onRedirect, onStatusChange, safeReturnTo]);

  return null;
}
