"use client";

let cachedCsrf: string | null = null;
let inflightCsrf: Promise<string> | null = null;

export function clearCsrfCache(): void {
  cachedCsrf = null;
  inflightCsrf = null;
}

/**
 * 全站客户端组件共享的单次 CSRF 令牌缓存，避免并发调用 /api/auth/context 互相覆写 Cookie。
 */
export async function getCsrfToken(forceRefresh = false): Promise<string> {
  if (forceRefresh) {
    clearCsrfCache();
  }
  if (cachedCsrf) return cachedCsrf;
  if (inflightCsrf) return inflightCsrf;

  inflightCsrf = (async () => {
    const res = await fetch("/api/auth/context", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error("无法获取安全校验令牌，请刷新页面重试");
    }
    const json = (await res.json()) as {
      ok?: boolean;
      data?: { csrf?: string };
    };
    const token = json?.data?.csrf;
    if (!token) {
      throw new Error("安全校验令牌响应无效");
    }
    cachedCsrf = token;
    return token;
  })().finally(() => {
    inflightCsrf = null;
  });

  return inflightCsrf;
}

export function makeIdempotencyKey(prefix = "of"): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replaceAll("-", "")
      : `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}_${rand}`.slice(0, 64);
}

export type ApiCallResult<T> =
  | { ok: true; status: number; data: T }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      requestId?: string;
      details?: Record<string, unknown>;
    };

export async function apiRequest<T>(
  url: string,
  options: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
    idempotencyKey?: string;
    ifMatchVersion?: number;
    formData?: FormData;
  },
): Promise<ApiCallResult<T>> {
  const method = options.method;
  const headers = new Headers();

  if (method !== "GET") {
    try {
      const csrf = await getCsrfToken();
      headers.set("X-CSRF-Token", csrf);
    } catch (err) {
      return {
        ok: false,
        status: 0,
        code: "CSRF_FETCH_FAILED",
        message: err instanceof Error ? err.message : "无法获取安全校验令牌",
      };
    }
  }

  if (options.idempotencyKey) {
    headers.set("Idempotency-Key", options.idempotencyKey);
  }
  if (options.ifMatchVersion !== undefined) {
    headers.set("If-Match", `"${options.ifMatchVersion}"`);
  }

  let body: BodyInit | undefined;
  if (options.formData) {
    body = options.formData;
  } else if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(options.body);
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      message: "网络连接失败，请检查网络后重试",
    };
  }

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }

  if (res.ok && payload && typeof payload === "object" && "ok" in payload) {
    const okPayload = payload as { ok: boolean; data: T };
    if (okPayload.ok) {
      return { ok: true, status: res.status, data: okPayload.data };
    }
  }

  const errObj =
    payload && typeof payload === "object" && "error" in payload
      ? (payload as {
          error?: {
            code?: string;
            message?: string;
            requestId?: string;
            details?: Record<string, unknown>;
          };
        }).error
      : undefined;

  // 若因会话轮转导致 CSRF 失效，清理缓存以便下次重试自动刷新
  if (errObj?.code === "CSRF_INVALID") {
    clearCsrfCache();
  }

  return {
    ok: false,
    status: res.status,
    code: errObj?.code ?? "REQUEST_FAILED",
    message: errObj?.message ?? `请求失败（HTTP ${res.status}）`,
    requestId: errObj?.requestId,
    details: errObj?.details,
  };
}
