"use client";

import * as React from "react";
import Link from "next/link";
import { CircleAlert } from "lucide-react";
import { Button } from "@/ui/primitives/Button";
import { buttonClasses } from "@/ui/primitives/button-styles";

export default function GlobalErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main
      id="main-content"
      className="flex min-h-screen flex-col items-center justify-center px-4 py-12"
    >
      <div
        role="alert"
        className="of-panel w-full max-w-[460px] p-7 text-center"
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]"
        >
          <CircleAlert className="h-5 w-5" strokeWidth={1.8} />
        </div>
        <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
          页面暂时无法加载
        </h1>
        <p className="mt-2.5 mb-0 text-[14px] leading-6 text-[var(--muted)]">
          请求处理过程中遇到临时故障。你可以重试操作，或返回首页继续浏览。
        </p>
        {error.digest ? (
          <p className="of-num mt-3 mb-0 rounded-[var(--radius-control)] bg-[var(--soft)] px-3 py-1.5 font-mono text-[12px] text-[var(--muted)]">
            请求编号：{error.digest}
          </p>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
          <Button variant="primary" size="md" onClick={() => reset()}>
            重试
          </Button>
          <Link
            href="/"
            className={buttonClasses({ variant: "secondary", size: "md" })}
          >
            返回首页
          </Link>
        </div>
      </div>
    </main>
  );
}
