import * as React from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import type { LegalSlug } from "@/modules/legal/templates";
import type { PublicLegalDocumentView } from "@/modules/privacy/legal-admin";

const LEGAL_NAV_ITEMS: ReadonlyArray<{ slug: LegalSlug; label: string }> = [
  { slug: "terms", label: "服务条款" },
  { slug: "privacy", label: "隐私政策" },
  { slug: "guidelines", label: "社区准则" },
  { slug: "cookies", label: "Cookie 说明" },
  { slug: "dmca", label: "版权申诉" },
  { slug: "disclaimer", label: "免责声明" },
  { slug: "about", label: "关于本站" },
];

/**
 * 纯 React 安全渲染受控法律 Markdown（零 dangerouslySetInnerHTML，杜绝 XSS）。
 */
export function SafeLegalMarkdown({ bodyMd }: { bodyMd: string }) {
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
}

export function LegalDocumentView({
  document: doc,
  revisions,
  basePath,
}: LegalDocumentViewProps) {
  const isPublished = doc.published && doc.status !== "unpublished" && doc.bodyMd.trim().length > 0;

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 px-4 py-8 md:flex-row md:px-6">
      <aside className="w-full shrink-0 md:w-52">
        <nav aria-label="法律与关于导航" className="flex flex-wrap gap-1 md:flex-col">
          {LEGAL_NAV_ITEMS.map((item) => {
            const href = item.slug === "about" ? "/about" : `/legal/${item.slug}`;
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
                {item.label}
              </Link>
            );
          })}
        </nav>
      </aside>

      <div className="of-panel min-w-0 flex-1 p-5 sm:p-7">
        {!isPublished ? (
          <section className="flex flex-col items-start gap-3 py-6" aria-live="polite">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]">
              <FileText className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
            </div>
            <h1 className="m-0 text-[22px] font-semibold leading-8 text-[var(--text)]">
              {doc.title}
            </h1>
            <span className="rounded-[4px] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--warn-text)]">
              暂未发布
            </span>
            <p className="m-0 max-w-[540px] text-[14px] leading-6 text-[var(--muted)]">
              该文档暂未正式发布。站点管理员正在整理并核对正式中文条款内容，发布完成后将在此公开展示。
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px]">
              <Link
                href="/"
                className="font-medium text-[var(--link)] no-underline hover:underline"
              >
                返回首页
              </Link>
              {doc.slug !== "about" ? (
                <Link
                  href="/legal/terms"
                  className="text-[var(--muted)] no-underline hover:text-[var(--text)] hover:underline"
                >
                  查看服务条款
                </Link>
              ) : null}
            </div>
          </section>
        ) : (
          <>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--muted)]">
                <span className="of-num">版本 r{doc.revision}</span>
                {doc.status === "archived" ? (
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
            </div>

            {revisions.length > 1 ? (
              <div className="mb-5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--muted)]">
                <span>历史版本：</span>
                {revisions.map((rev) => (
                  <Link
                    key={rev.revision}
                    href={`${basePath}?revision=${rev.revision}`}
                    className={`rounded border px-2 py-0.5 no-underline ${
                      rev.revision === doc.revision
                        ? "border-[var(--accent)] font-medium text-[var(--accent)]"
                        : "border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]"
                    }`}
                  >
                    r{rev.revision}
                  </Link>
                ))}
              </div>
            ) : null}

            <SafeLegalMarkdown bodyMd={doc.bodyMd} />
          </>
        )}
      </div>
    </div>
  );
}
