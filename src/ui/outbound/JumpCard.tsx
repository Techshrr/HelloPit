import * as React from "react";
import { AlertTriangle, CircleAlert, Clock, ExternalLink, ShieldAlert } from "lucide-react";
import type { OutboundClassification } from "@/modules/outbound/classify";
import { CopyHostButton } from "./CopyHostButton";
import { OutboundReportForm } from "./OutboundReportForm";

function DomainHighlight({
  hostAscii,
  hostUnicode,
  registrableDomain,
  subdomainPrefix,
  isIdn,
  allowCopy,
}: {
  hostAscii: string;
  hostUnicode: string;
  registrableDomain: string;
  subdomainPrefix: string;
  isIdn: boolean;
  allowCopy: boolean;
}) {
  return (
    <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-4 py-3 text-left">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          {isIdn ? (
            <div>
              <span className="mr-1.5 text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                Unicode
              </span>
              <bdi className="font-mono text-[15px] text-[var(--text)] [overflow-wrap:anywhere] break-all">
                {hostUnicode}
              </bdi>
            </div>
          ) : null}
          <div>
            {isIdn ? (
              <span className="mr-1.5 text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                ASCII
              </span>
            ) : null}
            <bdi className="font-mono text-[15px] text-[var(--text)] [overflow-wrap:anywhere] break-all">
              <span className="text-[var(--muted)]">{subdomainPrefix}</span>
              <strong className="font-semibold text-[var(--text)]">{registrableDomain}</strong>
            </bdi>
          </div>
        </div>
        {allowCopy ? <CopyHostButton host={hostAscii} /> : null}
      </div>
    </div>
  );
}

export interface JumpCardProps {
  siteName: string;
  status: "ready" | "blocked" | "invalid" | "expired" | "unavailable" | "policy_unavailable";
  refId?: string;
  classification?: OutboundClassification;
  backHref: string;
  backLabel: string;
  csrfToken?: string;
  challenge?: string;
  sourceUnavailableMessage?: string;
  workNotice?: string;
  isLoggedIn?: boolean;
  contactEmail?: string;
}

export function JumpCard({
  siteName,
  status,
  refId,
  classification,
  backHref,
  backLabel,
  csrfToken,
  challenge,
  sourceUnavailableMessage,
  workNotice,
  isLoggedIn = false,
  contactEmail,
}: JumpCardProps) {
  const isWarn = status === "ready" && classification?.decision === "warn";
  const isBlocked = status === "blocked";
  const isReady = status === "ready" && Boolean(classification && refId && csrfToken && challenge);

  let title = `即将离开 ${siteName}`;
  let lead = "你将前往以下网站，请核对域名。对方网站有自己的隐私和使用规则。";
  let iconBg = "border border-[var(--op-border)] bg-[var(--op-bg)] text-[var(--op-text)]";
  let iconNode: React.ReactNode = <ExternalLink className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />;

  if (isWarn) {
    title = "请再次核对目标";
    lead = "该链接存在以下需要特别注意的情况，请确认无误后再继续访问。";
    iconBg = "border border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]";
    iconNode = <AlertTriangle className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />;
  } else if (isBlocked) {
    title = "此链接已被限制";
    lead = "根据站点安全策略，此目标域名暂不允许通过跳转页访问。";
    iconBg = "border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]";
    iconNode = <ShieldAlert className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />;
  } else if (status === "invalid") {
    title = "链接格式不正确";
    lead = "该地址未通过安全校验（可能缺少协议、包含敏感参数、私网地址或额外参数）。";
    iconBg = "border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]";
    iconNode = <CircleAlert className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />;
  } else if (status === "expired") {
    title = "链接已失效，请从原文重新打开";
    lead = "临时跳转引用已超过有效期或不存在，无法继续解析原目标。";
    iconBg = "border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]";
    iconNode = <Clock className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />;
  } else if (status === "unavailable") {
    title = "来源内容已不可见";
    lead = sourceUnavailableMessage ?? "原内容已删除、隐藏或已编辑，旧链接引用已失效。";
    iconBg = "border border-[var(--border)] bg-[var(--soft)] text-[var(--muted)]";
    iconNode = <CircleAlert className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />;
  } else if (status === "policy_unavailable") {
    title = "暂时无法核对链接";
    lead = "策略核验服务暂时不可用，请稍后重试或返回原页面。";
    iconBg = "border border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]";
    iconNode = <AlertTriangle className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />;
  }

  const hostAscii = classification?.hostAscii ?? "";
  const hostUnicode = classification?.hostUnicode ?? hostAscii;
  const registrableDomain = classification?.registrableDomain ?? hostAscii;
  const subdomainPrefix = classification?.subdomainPrefix ?? "";

  return (
    <section
      aria-labelledby="jump-title"
      className="of-panel w-full max-w-[560px] p-5 sm:p-6"
    >
      <div className="mb-4 flex flex-col items-start gap-3">
        <div
          aria-hidden="true"
          className={`flex h-10 w-10 items-center justify-center rounded-full ${iconBg}`}
        >
          {iconNode}
        </div>
        <div className="min-w-0 space-y-1">
          <h1 id="jump-title" className="m-0 text-[20px] font-semibold leading-7 text-[var(--text)]">
            {title}
          </h1>
          <p className="m-0 text-[14px] leading-5 text-[var(--muted)]">{lead}</p>
        </div>
      </div>

      {/* 目标域名展示：仅在 ready 或 blocked 时显示去敏域名；expired/unavailable/invalid 绝不回显旧主机 */}
      {(isReady || isBlocked) && classification && hostAscii ? (
        <div className="mb-4 space-y-2.5">
          <DomainHighlight
            hostAscii={hostAscii}
            hostUnicode={hostUnicode}
            registrableDomain={registrableDomain}
            subdomainPrefix={subdomainPrefix}
            isIdn={classification.isIdn}
            allowCopy={!isBlocked}
          />

          {/* 去敏路径与查询/片段存在性提示（绝不回显原值） */}
          {!isBlocked ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--border)] px-3.5 py-2.5 text-[13px] text-[var(--muted)]">
              <div className="[overflow-wrap:anywhere] break-all">
                路径：<span className="font-mono text-[var(--text)]">{classification.displayPath ?? "/"}</span>
              </div>
              {(classification.hasQuery || classification.hasFragment) ? (
                <p className="m-0 mt-1 text-[12px] text-[var(--muted)]">
                  {classification.hasQuery ? "含查询参数（已隐藏原值）" : ""}
                  {classification.hasQuery && classification.hasFragment ? " · " : ""}
                  {classification.hasFragment ? "含页面锚点（已隐藏原值）" : ""}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="rounded-[var(--radius-control)] border border-[var(--danger-border,var(--border))] bg-[var(--danger-soft,rgba(220,38,38,0.06))] px-3.5 py-2.5 text-[13px] text-[var(--danger)]">
              限制原因：{classification.reason}
            </div>
          )}

          {/* 作品版本离站风险提醒（仅 ready 状态展示，无 JS 可用，不泄旧目标） */}
          {isReady && workNotice ? (
            <div
              role="note"
              className="flex items-start gap-2 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3.5 py-2.5 text-[13px] leading-5 text-[var(--warn-text)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden="true" />
              <span>{workNotice}</span>
            </div>
          ) : null}

          {/* 警告原因列表（HTTP 明文 / IDN / 短链 / 规则警示，可同时展示多项） */}
          {isWarn && classification.reasons.length > 0 ? (
            <ul className="m-0 list-disc space-y-1 rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] py-2.5 pr-3.5 pl-7 text-[13px] text-[var(--warn-text)]">
              {classification.reasons.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* 原生表单确认继续（零 JS 可用；仅 ready 状态渲染继续按钮；默认焦点位于返回） */}
      {isReady ? (
        <form
          method="POST"
          action={`/jump/${encodeURIComponent(refId!)}/continue`}
          className="space-y-4"
        >
          <input type="hidden" name="csrf" value={csrfToken!} />
          <input type="hidden" name="challenge" value={challenge!} />

          {isWarn ? (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3.5 py-3 text-[13px] text-[var(--text)]">
              <input
                type="checkbox"
                name="acknowledged"
                value="1"
                required
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
              />
              <span>我已核对域名，仍要继续</span>
            </label>
          ) : null}

          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
            <a
              href={backHref}
              autoFocus
              className="of-press of-hover-surface inline-flex min-h-[44px] w-full items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] font-medium text-[var(--text)] no-underline sm:w-auto sm:flex-1"
            >
              {backLabel}
            </a>
            <button
              type="submit"
              className="of-press of-hover-dim inline-flex min-h-[44px] w-full items-center justify-center rounded-[var(--radius-control)] bg-[var(--accent)] px-4 text-[14px] font-medium text-[var(--on)] cursor-pointer sm:w-auto sm:flex-1"
            >
              继续访问
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <a
            href={backHref}
            autoFocus
            className="of-press of-hover-surface inline-flex min-h-[44px] w-full items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-4 text-[14px] font-medium text-[var(--text)] no-underline sm:w-auto sm:flex-1"
          >
            {backLabel}
          </a>
          {status === "policy_unavailable" && refId ? (
            <a
              href={`/jump/${encodeURIComponent(refId)}`}
              className="of-press of-hover-dim inline-flex min-h-[44px] w-full items-center justify-center rounded-[var(--radius-control)] bg-[var(--accent)] px-4 text-[14px] font-medium text-[var(--on)] no-underline sm:w-auto sm:flex-1"
            >
              重试核验
            </a>
          ) : null}
        </div>
      )}

      <footer className="mt-5 border-t border-[var(--border)] pt-3 text-[12px] leading-5 text-[var(--muted)]">
        <p className="m-0">本站不为目标内容或后续跳转提供担保。</p>
        {(isReady || isBlocked) && refId ? (
          <div className="mt-2">
            {isLoggedIn && csrfToken ? (
              <OutboundReportForm
                refId={refId}
                csrfToken={csrfToken}
                defaultReason={isBlocked ? "false_positive" : "phishing"}
              />
            ) : contactEmail ? (
              <span>
                如发现异常或误拦，请联系站务：{contactEmail}
              </span>
            ) : null}
          </div>
        ) : null}
      </footer>
    </section>
  );
}
