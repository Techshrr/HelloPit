import Link from "next/link";
import { Badge, EmptyState } from "@/ui/primitives";

export interface PublicRulingItem {
  id: string;
  caseId: string;
  kind: string;
  decision: string | null;
  publicSummary: string;
  day: string | null;
}

const DECISION_MAP: Record<string, { label: string; tone: "neutral" | "good" | "warn" | "danger" }> = {
  confirm: { label: "确认违规", tone: "danger" },
  dismiss: { label: "已驳回", tone: "neutral" },
  uphold: { label: "维持原判", tone: "warn" },
  overturn: { label: "已改判", tone: "good" },
};

const RULING_KIND_ZH: Record<string, string> = {
  risk_topic: "主题审核",
  risk_comment: "评论审核",
  turnstile_topic: "人机复核主题",
  turnstile_comment: "人机复核评论",
  report_topic: "主题举报",
  report_comment: "评论举报",
  report_user: "用户举报",
  report_giveaway: "活动举报",
  report_work_version: "作品版本风险",
  report_outbound: "外链举报",
  invite_review: "候补邀请审核",
  topic_request: "楼主申请",
  appeal: "治理申诉",
};

export function RulingsListView({ items }: { items: PublicRulingItem[] }) {
  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-[22px] font-semibold text-[var(--text)]">公开裁决日志</h1>
        <p className="text-[14px] text-[var(--muted)]">
          仅展示经人工撰写的脱敏摘要，按日记录规则、动作与结果，不包含举报人及私密信息。
        </p>
      </div>

      {items.length === 0 ? (
        <EmptyState title="暂无公开裁决记录" description="站点完成脱敏摘要发布后会在此处展示。" />
      ) : (
        <div className="of-panel divide-y divide-[var(--border)]">
          {items.map((item) => {
            const dec = item.decision
              ? DECISION_MAP[item.decision] ?? { label: item.decision, tone: "neutral" as const }
              : { label: "已结案", tone: "neutral" as const };
            return (
              <article key={item.id} className="p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium text-[var(--muted)]">
                      {item.day ?? "—"}
                    </span>
                    <Badge tone={dec.tone}>{dec.label}</Badge>
                    <Badge tone="neutral">{RULING_KIND_ZH[item.kind] ?? "治理裁决"}</Badge>
                  </div>
                  <span className="of-num text-[12px] text-[var(--muted)]">编号 #{item.caseId}</span>
                </div>
                <p className="text-[14px] leading-6 text-[var(--text)] whitespace-pre-wrap">
                  {item.publicSummary}
                </p>
              </article>
            );
          })}
        </div>
      )}

      <div className="text-[13px] text-[var(--muted)]">
        如对本人相关裁决有异议，可在 14 日内前往{" "}
        <Link href="/appeals" className="text-[var(--link)] hover:underline">
          申诉中心
        </Link>{" "}
        提交复核申请。
      </div>
    </div>
  );
}
