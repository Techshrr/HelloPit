"use client";

import * as React from "react";

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          callback?: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        },
      ) => string;
      reset?: (widgetId: string) => void;
      remove?: (widgetId: string) => void;
    };
  }
}

const TURNSTILE_SCRIPT_ID = "cf-turnstile-api-script";
const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export interface TurnstileWidgetProps {
  enabled: boolean;
  siteKey: string | null | undefined;
  action: string;
  onTokenChange: (token: string) => void;
  className?: string;
}

/**
 * Cloudflare Turnstile 客户端组件：
 * - 仅当服务端明确下发 enabled=true 且存在 siteKey 时才注入外部脚本
 * - 未启用或缺少 siteKey 时完全不渲染、不发起任何外部请求
 */
export function TurnstileWidget({
  enabled,
  siteKey,
  action,
  onTokenChange,
  className,
}: TurnstileWidgetProps) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const widgetIdRef = React.useRef<string | null>(null);
  const onTokenRef = React.useRef(onTokenChange);

  React.useEffect(() => {
    onTokenRef.current = onTokenChange;
  }, [onTokenChange]);

  React.useEffect(() => {
    const trimmedKey = siteKey?.trim();
    if (!enabled || !trimmedKey || typeof window === "undefined") {
      return;
    }

    let cancelled = false;

    const mountWidget = () => {
      if (cancelled || !containerRef.current || !window.turnstile) return;
      if (widgetIdRef.current) {
        try {
          window.turnstile.remove?.(widgetIdRef.current);
        } catch {
          // 忽略销毁异常
        }
        widgetIdRef.current = null;
      }
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: trimmedKey,
        action,
        callback: (token) => {
          if (!cancelled) onTokenRef.current(token);
        },
        "expired-callback": () => {
          if (!cancelled) onTokenRef.current("");
        },
        "error-callback": () => {
          if (!cancelled) onTokenRef.current("");
        },
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      let script = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement("script");
        script.id = TURNSTILE_SCRIPT_ID;
        script.src = TURNSTILE_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      script.addEventListener("load", mountWidget);
      return () => {
        cancelled = true;
        script?.removeEventListener("load", mountWidget);
        if (widgetIdRef.current && window.turnstile) {
          try {
            window.turnstile.remove?.(widgetIdRef.current);
          } catch {
            // 忽略销毁异常
          }
          widgetIdRef.current = null;
        }
      };
    }

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove?.(widgetIdRef.current);
        } catch {
          // 忽略销毁异常
        }
        widgetIdRef.current = null;
      }
    };
  }, [enabled, siteKey, action]);

  if (!enabled || !siteKey?.trim()) {
    return null;
  }

  return <div ref={containerRef} className={className} />;
}
