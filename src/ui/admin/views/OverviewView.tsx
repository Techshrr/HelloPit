"use client";

import * as React from "react";
import Link from "next/link";
import { RefreshCw, ArrowRight } from "lucide-react";
import { apiRequest } from "@/ui/forum/api-client";
import { Badge, Button, EmptyState, ErrorState, Skeleton } from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { formatAdminDateTime } from "../format";
import { hasAdminRole, type AdminRole } from "../nav";

interface MetricCardDef {
  id: string;
  label: string;
  href: string;
  value: number | string | null;
  hint: string;
  tone?: "neutral" | "warn" | "danger" | "good" | "link";
  minRole: AdminRole;
}

interface OverviewPayload {
  scope?: "global" | "moderator";
  timezone?: string;
  todayDay?: string;
  todayNewTopics?: number;
  todayNewComments?: number;
  pendingModerationCount?: number;
  oldestPendingAt?: string | null;
  openReportsCount?: number;
  activeUsers7d?: number;
  adminOps?: {
    bouncedMailCount: number;
    deadJobCount: number;
    retryJobCount: number;
    backupAgeMinutes: number | null;
    lastBackupRef: string | null;
  } | null;
  communityOps?: {
    todayCheckins: number;
    validEntriesCount: number;
    unfulfilledAwardsCount: number;
    falsePositiveAppealsCount: number;
  } | null;
}

export function OverviewView({ role }: { role: AdminRole }) {
  const [data, setData] = React.useState<OverviewPayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string; status: number } | null>(null);
  const [queueCount, setQueueCount] = React.useState<number | null>(null);
  const [appealCount, setAppealCount] = React.useState<number | null>(null);
  const [giveawayCount, setGiveawayCount] = React.useState<number | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<OverviewPayload>("/api/admin/overview", { method: "GET" });
    if (res.ok) {
      setData(res.data);
      setLoading(false);
      return;
    }

    // 若 /api/admin/overview 尚未上线，回退读取已就绪的 Wave 5A 队列计数，同时保留明确提示
    const [qRes, aRes, gRes] = await Promise.all([
      apiRequest<{ total?: number }>("/api/admin/moderation/queue?page=1", { method: "GET" }),
      hasAdminRole(role, "admin")
        ? apiRequest<{ total?: number }>("/api/admin/appeals?status=submitted&page=1", { method: "GET" })
        : Promise.resolve(null),
      hasAdminRole(role, "admin")
        ? apiRequest<{ total?: number }>("/api/admin/giveaways?state=submitted&page=1", { method: "GET" })
        : Promise.resolve(null),
    ]);

    if (qRes.ok && typeof qRes.data.total === "number") setQueueCount(qRes.data.total);
    if (aRes && aRes.ok && typeof aRes.data.total === "number") setAppealCount(aRes.data.total);
    if (gRes && gRes.ok && typeof gRes.data.total === "number") setGiveawayCount(gRes.data.total);

    if (res.status === 404) {
      setData({});
      setError({
        status: res.status,
        message: "聚合仪表盘接口（/api/admin/overview）尚未就绪，以下已展示实时队列汇总。",
        requestId: res.requestId,
      });
    } else {
      setError({
        status: res.status,
        message: res.message,
        requestId: res.requestId,
      });
    }
    setLoading(false);
  }, [role]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const cards = React.useMemo<MetricCardDef[]>(() => {
    const d = data ?? {};
    const backupMinutes = d.adminOps?.backupAgeMinutes;
    const backupDisplay =
      backupMinutes !== undefined && backupMinutes !== null
        ? backupMinutes >= 60
          ? `${(backupMinutes / 60).toFixed(1)}h`
          : `${backupMinutes}m`
        : "—";
    const all: MetricCardDef[] = [
      {
        id: "pending-cases",
        label: "待审案件",
        href: "/admin/moderation?status=pending_review",
        value: d.pendingModerationCount ?? queueCount ?? "—",
        hint: d.oldestPendingAt ? `最久：${formatAdminDateTime(d.oldestPendingAt, d.timezone)}` : "点击进入审核队列",
        tone: "warn",
        minRole: "moderator",
      },
      {
        id: "open-reports",
        label: "未决举报",
        href: "/admin/reports?status=reported",
        value: d.openReportsCount ?? "—",
        hint: "按风险与原因筛选处置",
        tone: "danger",
        minRole: "moderator",
      },
      {
        id: "open-appeals",
        label: "待复核申诉",
        href: "/admin/appeals?status=submitted",
        value: d.communityOps?.falsePositiveAppealsCount ?? appealCount ?? "—",
        hint: "原裁决者须自动回避",
        tone: "link",
        minRole: "admin",
      },
      {
        id: "today-topics",
        label: "今日新增主题",
        href: "/admin/moderation",
        value: d.todayNewTopics ?? "—",
        hint: d.todayNewComments !== undefined ? `今日回复 ${d.todayNewComments}` : "辖区实时统计",
        tone: "neutral",
        minRole: "moderator",
      },
      {
        id: "active-7d",
        label: "近 7 日活跃",
        href: hasAdminRole(role, "admin") ? "/admin/users" : "/admin/moderation",
        value: d.activeUsers7d ?? "—",
        hint: "活跃发帖与互动成员",
        tone: "good",
        minRole: "moderator",
      },
      {
        id: "valid-entries",
        label: "有效活动参与",
        href: "/admin/giveaways",
        value: d.communityOps?.validEntriesCount ?? giveawayCount ?? "—",
        hint: "抽奖规则与库存核验",
        tone: "link",
        minRole: "admin",
      },
      {
        id: "actual-checkins",
        label: "今日实签人数",
        href: "/admin/growth",
        value: d.communityOps?.todayCheckins ?? "—",
        hint: "不含补签与异常撤销",
        tone: "good",
        minRole: "admin",
      },
      {
        id: "unfulfilled-awards",
        label: "待履约奖品",
        href: "/admin/giveaways?state=fulfilling",
        value: d.communityOps?.unfulfilledAwardsCount ?? "—",
        hint: "实物与数字码履约进度",
        tone: "warn",
        minRole: "admin",
      },
      {
        id: "bounced-mails",
        label: "退信/失败邮件",
        href: "/admin/mail?status=failed",
        value: d.adminOps?.bouncedMailCount ?? "—",
        hint: "查看脱敏投递日志",
        tone: "danger",
        minRole: "admin",
      },
      {
        id: "dead-jobs",
        label: "死信任务积压",
        href: "/admin/jobs?status=dead",
        value: d.adminOps?.deadJobCount ?? "—",
        hint: "管理员只读，所有者可重放",
        tone: "danger",
        minRole: "admin",
      },
      {
        id: "backup-age",
        label: "备份间隔",
        href: "/admin/storage",
        value: backupDisplay,
        hint: d.adminOps?.lastBackupRef ? `最近备份：${d.adminOps.lastBackupRef}` : "存储与备份状态检查",
        tone: "neutral",
        minRole: "owner",
      },
    ];
    return all.filter((c) => hasAdminRole(role, c.minRole));
  }, [appealCount, data, giveawayCount, queueCount, role]);

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="运营概览"
        description={
          role === "moderator"
            ? "仅显示您当前在任辖区内的审核、举报与申诉指标。点击卡片可下钻至对应筛选队列。"
            : "汇总社区治理、活动运营与系统健康状态。每项指标均可下钻到对应筛选队列。"
        }
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      {error && error.status !== 404 ? (
        <div className="of-panel">
          <ErrorState
            title="加载概览失败"
            reason={error.message}
            requestId={error.requestId}
            action={
              <Button variant="secondary" onClick={() => void load()}>
                重试
              </Button>
            }
          />
        </div>
      ) : null}

      {error && error.status === 404 ? (
        <div
          role="status"
          className="rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
        >
          {error.message}
        </div>
      ) : null}

      {loading && !data ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="of-panel p-5 space-y-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-16" />
              <Skeleton className="h-3.5 w-36" />
            </div>
          ))}
        </div>
      ) : cards.length === 0 ? (
        <div className="of-panel">
          <EmptyState title="暂无可展示指标" description="当前角色没有匹配的概览数据。" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((card) => (
            <Link
              key={card.id}
              href={card.href}
              className="of-panel of-hover-surface group flex flex-col justify-between gap-3 p-5 no-underline"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-medium text-[var(--muted)]">
                  {card.label}
                </span>
                <Badge tone={card.tone ?? "neutral"}>下钻</Badge>
              </div>
              <div className="of-num text-[28px] font-semibold leading-9 text-[var(--text)]">
                {card.value}
              </div>
              <div className="flex items-center justify-between gap-2 text-[13px] text-[var(--muted)]">
                <span className="truncate">{card.hint}</span>
                <ArrowRight
                  className="h-4 w-4 shrink-0 transition-transform group-hover:translate-x-0.5"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </div>
            </Link>
          ))}
        </div>
      )}

      <section className="of-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
            快捷工作入口
          </h2>
          {data?.todayDay ? (
            <span className="text-[12px] text-[var(--muted)]">
              统计日期：{data.todayDay}（{data.timezone ?? "UTC"}）
            </span>
          ) : null}
        </div>
        <div className="mt-4 flex flex-wrap gap-2.5">
          <Link
            href="/admin/moderation"
            className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
          >
            处理内容审核
          </Link>
          <Link
            href="/admin/reports"
            className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
          >
            处理举报队列
          </Link>
          {hasAdminRole(role, "admin") ? (
            <>
              <Link
                href="/admin/appeals"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
              >
                复核申诉
              </Link>
              <Link
                href="/admin/users"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
              >
                检索用户
              </Link>
              <Link
                href="/admin/giveaways"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
              >
                审核活动
              </Link>
              <Link
                href="/admin/settings"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
              >
                站点设置
              </Link>
            </>
          ) : null}
          {hasAdminRole(role, "owner") ? (
            <Link
              href="/admin/moderators"
              className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
            >
              管理版主任期
            </Link>
          ) : null}
        </div>
      </section>
    </div>
  );
}
