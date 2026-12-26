import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { logger } from "@/lib/logger";
import { AppError, type ErrorCode, getHttpStatus, isAppError } from "./errors";

export const REQUEST_ID_HEADER = "x-request-id";
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

export interface ApiSuccessEnvelope<T> {
  ok: true;
  data: T;
}

export interface ApiErrorEnvelope {
  ok: false;
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    details?: Record<string, unknown>;
  };
}

export function generateRequestId(): string {
  return `req_${crypto.randomUUID().replaceAll("-", "")}`;
}

export function normalizeRequestId(candidate: string | null | undefined): string {
  if (candidate && REQUEST_ID_PATTERN.test(candidate.trim())) {
    return candidate.trim();
  }
  return generateRequestId();
}

export function getRequestId(request: Request): string {
  return normalizeRequestId(request.headers.get(REQUEST_ID_HEADER));
}

export interface ResponseOptions {
  status?: number;
  headers?: HeadersInit;
  noStore?: boolean;
  retryAfter?: number;
}

function applyCommonHeaders(
  headers: Headers,
  requestId: string,
  options?: ResponseOptions,
): void {
  headers.set("X-Request-Id", requestId);
  if (options?.noStore) {
    headers.set("Cache-Control", "private, no-store");
  }
  if (options?.retryAfter !== undefined) {
    headers.set("Retry-After", String(Math.max(1, Math.floor(options.retryAfter))));
  }
}

export function apiOk<T>(
  data: T,
  requestId: string,
  options: ResponseOptions = {},
): NextResponse<ApiSuccessEnvelope<T>> {
  const headers = new Headers(options.headers);
  applyCommonHeaders(headers, requestId, options);
  return NextResponse.json(
    { ok: true, data },
    {
      status: options.status ?? 200,
      headers,
    },
  );
}

export function apiError(
  code: ErrorCode,
  requestId: string,
  options: ResponseOptions & {
    message?: string;
    details?: Record<string, unknown>;
  } = {},
): NextResponse<ApiErrorEnvelope> {
  const status = options.status ?? getHttpStatus(code);
  const headers = new Headers(options.headers);
  applyCommonHeaders(headers, requestId, {
    ...options,
    noStore: options.noStore ?? true,
  });

  const payload: ApiErrorEnvelope = {
    ok: false,
    error: {
      code,
      message: options.message ?? new AppError(code).message,
      requestId,
      ...(options.details ? { details: options.details } : {}),
    },
  };

  return NextResponse.json(payload, { status, headers });
}

export function mapErrorToResponse(
  err: unknown,
  requestId: string,
): NextResponse<ApiErrorEnvelope> {
  if (isAppError(err)) {
    return apiError(err.code, requestId, {
      status: err.status,
      message: err.message,
      details: err.details,
      retryAfter: err.retryAfter,
    });
  }

  if (err instanceof ZodError) {
    const fields = err.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
    return apiError("VALIDATION_ERROR", requestId, {
      details: { fields },
    });
  }

  logger.error("api.unhandled_error", { requestId, error: err });
  return apiError("INTERNAL_ERROR", requestId);
}

export interface ApiHandlerContext<TParams = Record<string, string>> {
  requestId: string;
  params: TParams;
}

export function withApiHandler<
  TParams = Record<string, string>,
  TContext extends { params?: Promise<TParams> } = { params?: Promise<TParams> },
>(
  handler: (
    request: Request,
    ctx: ApiHandlerContext<TParams>,
  ) => Promise<Response>,
  options: { routeName?: string; noStore?: boolean } = {},
) {
  return async (request: Request, context?: TContext): Promise<Response> => {
    const requestId = getRequestId(request);
    const start = Date.now();
    try {
      const params = context?.params
        ? await context.params
        : ({} as TParams);
      const response = await handler(request, { requestId, params });
      response.headers.set("X-Request-Id", requestId);
      if (options.noStore && !response.headers.has("Cache-Control")) {
        response.headers.set("Cache-Control", "private, no-store");
      }
      logger.info("api.request", {
        requestId,
        route: options.routeName,
        method: request.method,
        path: new URL(request.url).pathname,
        status: response.status,
        durationMs: Date.now() - start,
      });
      return response;
    } catch (err) {
      const response = mapErrorToResponse(err, requestId);
      logger.warn("api.request_error", {
        requestId,
        route: options.routeName,
        method: request.method,
        path: new URL(request.url).pathname,
        status: response.status,
        durationMs: Date.now() - start,
      });
      return response;
    }
  };
}
