import * as React from "react";
import { Inbox, CircleAlert } from "lucide-react";
import { cn } from "@/ui/utils/cn";

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

export function EmptyState({
  title,
  description,
  icon,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center px-4 py-10 text-center sm:px-6 sm:py-12",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]"
      >
        {icon ?? <Inbox className="h-5 w-5" strokeWidth={1.8} />}
      </div>
      <h2 className="m-0 text-[16px] font-semibold leading-6 text-[var(--text)]">
        {title}
      </h2>
      {description ? (
        <p className="mt-1.5 mb-0 max-w-[420px] text-[14px] leading-6 text-[var(--muted)]">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  title: string;
  reason: string;
  requestId?: string;
  action?: React.ReactNode;
  className?: string;
}

export function ErrorState({
  title,
  reason,
  requestId,
  action,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center justify-center px-4 py-10 text-center sm:px-6 sm:py-12",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]"
      >
        <CircleAlert className="h-5 w-5" strokeWidth={1.8} />
      </div>
      <h2 className="m-0 text-[16px] font-semibold leading-6 text-[var(--text)]">
        {title}
      </h2>
      <p className="mt-1.5 mb-0 max-w-[460px] text-[14px] leading-6 text-[var(--muted)]">
        {reason}
      </p>
      {requestId ? (
        <p className="of-num mt-2 mb-0 font-mono text-[12px] text-[var(--muted)]">
          请求编号：{requestId}
        </p>
      ) : null}
      {action ? <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">{action}</div> : null}
    </div>
  );
}
