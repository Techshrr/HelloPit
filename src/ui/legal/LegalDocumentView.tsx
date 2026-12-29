import * as React from "react";
import Link from "next/link";
import type { LegalLocale, LegalSlug } from "@/modules/legal/templates";
import type { PublicLegalDocumentView } from "@/modules/privacy";

const LEGAL_NAV_ITEMS: ReadonlyArray<{ slug: LegalSlug; label: string; enLabel: string }> = [
  { slug: "terms", label: "服务条款", enLabel: "Terms" },
  { slug: "privacy", label: "隐私政策", enLabel: "Privacy" },
  { slug: "guidelines", label: "社区准则", enLabel: "Guidelines" },
  { slug: "cookies", label: "Cookie 说明", enLabel: "Cookies" },
  { slug: "dmca", label: "版权申诉", enLabel: "DMCA" },
  { slug: "disclaimer", label: "免责声明", enLabel: "Disclaimer" },
  { slug: "about", label: "关于本站", enLabel: "About" },
];

/**
 * 纯 React 安全渲染受控法律 Markdown（零 dangerouslySetInnerHTML，杜绝 XSS）。
 */
function SafeLegalMarkdown({ bodyMd }: { bodyMd: string }) {
  const lines = bodyMd.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = (key: string) => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={key} className="my-3 list-disc space-y-1 pl-6 text-[15px] leading-7 text-[var(--text)]">
        {listItems.map((item, idx) => (
          <li key={idx}>{item}</li>
        ))}
      </ul>,
    );
    listItems = [];
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line) {
      flushList(`ul-${idx}`);
      return;
    }
    if (line.startsWith("- ") || line.startsWith("* ")) {
      listItems.push(line.slice(2));
      return;
    }
    flushList(`ul-${idx}`);
    if (line.startsWith("# ")) {
      blocks.push(
        <h1 key={idx} className="m-0 mb-3 text-[24px] font-semibold leading-8 text-[var(--text)]">
          {line.slice(2)}
        </h1>,
      );
    } else if (line.startsWith("## ")) {
      blocks.push(
        <h2 key={idx} className="mt-6 mb-2 text-[18px] font-semibold leading-7 text-[var(--text)]">
          {line.slice(3)}
        </h2>,
      );
    } else if (line.startsWith("### ")) {
      blocks.push(
        <h3 key={idx} className="mt-4 mb-1.5 text-[16px] font-semibold leading-6 text-[var(--text)]">
          {line.slice(4)}
        </h3>,
      );
    } else {
      blocks.push(
        <p key={idx} className="my-2.5 text-[15px] leading-7 text-[var(--text)] [overflow-wrap:anywhere]">
          {line}
        </p>,
      );
    }
  });
  flushList("ul-end");
  return <article className="min-w-0">{blocks}</article>;
}

export interface LegalDocumentViewProps {
  document: PublicLegalDocumentView;
  revisions: ReadonlyArray<{
    revision: number;
    status: string;
    effectiveAt: string | null;
    publishedAt: string | null;
  }>;
  basePath: string;
  currentLocale: LegalLocale;
}

export function LegalDocumentView({
  document: doc,
  revisions,
  basePath,
  currentLocale,
}: LegalDocumentViewProps) {
  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 px-4 py-8 md:flex-row md:px-6">
      <aside className="w-full shrink-0 md:w-52">
        <nav
          aria-label="法律与关于导航"
          className="flex flex-wrap gap-1 md:flex-col"
        >
          {LEGAL_NAV_ITEMS.map((item) => {
            const href =
              item.slug === "about"
                ? `/about${currentLocale === "en" ? "?locale=en" : ""}`
                : `/legal/${item.slug}${currentLocale === "en" ? "?locale=en" : ""}`;
            const active = item.slug === doc.slug;
            return (
              <Link
                key={item.slug}
                href={href}
                aria-current={active ? "page" : undefined}
                className={`of-press rounded-[var(--radius-control)] px-3 py-2 text-[14px] no-underline ${
                  active
                    ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent-text)]"
                    : "text-[var(--muted)] of-hover-surface hover:text-[var(--text)]"
                }`}
              >
                {currentLocale === "en" ? item.enLabel : item.label}
              </Link>
            );
          })}
        </nav>
      </aside>

      <div className="of-panel min-w-0 flex-1 p-5 sm:p-7">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">
            <span className="of-num">版本 r{doc.revision}</span>
            {doc.source === "template_fallback" ? (
              <span className="rounded-[4px] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2 py-0.5 text-[12px] font-medium text-[var(--warn-text)]">
                草稿模板预览
              </span>
            ) : doc.status === "archived" ? (
              <span className="rounded-[4px] border border-[var(--border)] bg-[var(--soft)] px-2 py-0.5 text-[12px] font-medium text-[var(--muted)]">
                历史存档版本
              </span>
            ) : (
              <span className="rounded-[4px] border border-[var(--mod-border)] bg-[var(--mod-bg)] px-2 py-0.5 text-[12px] font-medium text-[var(--mod-text)]">
                当前生效
              </span>
            )}
            {doc.effectiveAt ? (
              <span className="of-num">生效：{doc.effectiveAt.slice(0, 10)}</span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)] text-[12px]">
              <Link
                href={`${basePath}?locale=zh-CN`}
                className={`px-2.5 py-1.5 no-underline ${
                  currentLocale === "zh-CN"
                    ? "bg-[var(--accent)] font-medium text-[var(--on)]"
                    : "bg-[var(--surface)] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]"
                }`}
              >
                中文
              </Link>
              <Link
                href={`${basePath}?locale=en`}
                className={`px-2.5 py-1.5 no-underline ${
                  currentLocale === "en"
                    ? "bg-[var(--accent)] font-medium text-[var(--on)]"
                    : "bg-[var(--surface)] text-[var(--muted)] of-hover-surface hover:text-[var(--text)]"
                }`}
              >
                English
              </Link>
            </div>
          </div>
        </div>

        {revisions.length > 1 ? (
          <div className="mb-5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
            <span>历史版本：</span>
            {revisions.map((rev) => (
              <Link
                key={rev.revision}
                href={`${basePath}?locale=${currentLocale}&revision=${rev.revision}`}
                className={`rounded border px-2 py-0.5 no-underline ${
                  rev.revision === doc.revision
                    ? "border-[var(--accent)] text-[var(--accent)] font-medium"
                    : "border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                r{rev.revision}
              </Link>
            ))}
          </div>
        ) : null}

        <SafeLegalMarkdown bodyMd={doc.bodyMd} />

        <div className="mt-8 border-t border-[var(--border)] pt-4 text-[12px] text-[var(--muted)] [overflow-wrap:anywhere]">
          内容摘要 (SHA-256)：<code className="font-mono">{doc.checksum.slice(0, 24)}…</code>
        </div>
      </div>
    </div>
  );
}
