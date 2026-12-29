"use client";

import * as React from "react";

export function CopyHostButton({ host }: { host: string }) {
  const [copied, setCopied] = React.useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(host);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className="of-press of-hover-surface inline-flex min-h-[32px] items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12px] font-medium text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
    >
      {copied ? "已复制域名" : "复制域名"}
    </button>
  );
}
