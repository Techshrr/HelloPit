"use client";

import * as React from "react";
import Link from "next/link";
import { RefreshCw, ArrowRight } from "lucide-react";
import { apiRequest } from "@/ui/forum/api-client";
import { Badge, Button, EmptyState, ErrorState, Skeleton, type BadgeTone } from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { formatAdminDateTime } from "../format";
import { hasAdminRole, type AdminRole } from "../nav";

type MetricGroupKey = "todo" | "activity" | "system";

interface MetricCardDef {
  id: string;
  group: MetricGroupKey;
  label: string;
  href: string;
  value: number | string | null;
  available: boolean;
  alertCount?: number;
  alertTone?: "warn" | "danger";
  badgeLabel?: string;
  badgeTone?: BadgeTone;
  hint: string;
  minRole: AdminRole;
}

interface BackupHealthPayload {
  source?: "status_file" | "releases_fallback";
  lastStatus: "ok" | "failed" | "unknown";
  backupAgeMinutes: number | null;
  scheduledIntervalMinutes: number | null;
  guaranteedRpoMinutes: number | null;
  rpoGuaranteeStatus: "meets_target" | "exceeds_target_without_wal" | "unscheduled" | "unknown";
  diskUsedPercent: number | null;
  remoteOffsiteStatus: "synced" | "failed" | "pending_unconfigured" | "unknown";
  alertLevel: "ok" | "info" | "warning" | "critical";
  lastBackupId: string | null;
  lastSuccessAt: string | null;
  rpoExplanation: string;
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
  backupHealth?: BackupHealthPayload | null;
  communityOps?: {
    todayCheckins: number;
    validEntriesCount: number;
    unfulfilledAwardsCount: number;
    falsePositiveAppealsCount: number;
  } | null;
}

const GROUP_META: ReadonlyArray<{ key: MetricGroupKey; title: string; desc: string }> = [
  { key: "todo", title: "待处理", desc: "需要及时裁决、复核或履约的社区队列" },
  { key: "activity", title: "社区动态", desc: "近 24 小时及 7 日内活跃与互动趋势" },
  { key: "system", title: "系统运行", desc: "邮件投递、后台任务队列与备份健康（区分样本年龄与持续 RPO）" },
];

function formatMinutesShort(minutes: number): string {
  if (minutes >= 60) return `${(minutes / 60).toFixed(1)} 小时`;
  return `${minutes} 分钟`;
}

function translateBackupStatus(status: BackupHealthPayload["lastStatus"] | undefined): {
  label: string;
  tone: BadgeTone;
} {
  if (status === "ok") return { label: "正常", tone: "good" };
  if (status === "failed") return { label: "失败", tone: "danger" };
  return { label: "待配置", tone: "neutral" };
}

function translateRpoStatus(
  status: BackupHealthPayload["rpoGuaranteeStatus"] | undefined,
): { label: string; tone: BadgeTone } {
  switch (status) {
    case "meets_target":
      return { label: "满足目标", tone: "good" };
    case "exceeds_target_without_wal":
      return { label: "未达 15 分钟目标（无 WAL）", tone: "warn" };
    case "unscheduled":
      return { label: "待配置", tone: "neutral" };
    default:
      return { label: "未知", tone: "neutral" };
  }
}

function translateRemoteStatus(
  status: BackupHealthPayload["remoteOffsiteStatus"] | undefined,
): { label: string; tone: BadgeTone } {
  switch (status) {
    case "synced":
      return { label: "已同步", tone: "good" };
    case "failed":
      return { label: "失败", tone: "danger" };
    case "pending_unconfigured":
      return { label: "待配置", tone: "neutral" };
    default:
      return { label: "待配置", tone: "neutral" };
  }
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
        message: "聚合仪表盘接口（/api/admin/overview）暂不可用，以下已展示可用的实时队列汇总。",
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
    const pendingVal =
      typeof d.pendingModerationCount === "number" ? d.pendingModerationCount : queueCount;
    const reportsVal = typeof d.openReportsCount === "number" ? d.openReportsCount : null;
    const appealsVal =
      typeof d.communityOps?.falsePositiveAppealsCount === "number"
        ? d.communityOps.falsePositiveAppealsCount
        : appealCount;
    const awardsVal =
      typeof d.communityOps?.unfulfilledAwardsCount === "number"
        ? d.communityOps.unfulfilledAwardsCount
        : null;
    const topicsVal = typeof d.todayNewTopics === "number" ? d.todayNewTopics : null;
    const active7dVal = typeof d.activeUsers7d === "number" ? d.activeUsers7d : null;
    const entriesVal =
      typeof d.communityOps?.validEntriesCount === "number"
        ? d.communityOps.validEntriesCount
        : giveawayCount;
    const checkinsVal =
      typeof d.communityOps?.todayCheckins === "number" ? d.communityOps.todayCheckins : null;
    const bouncedVal =
      typeof d.adminOps?.bouncedMailCount === "number" ? d.adminOps.bouncedMailCount : null;
    const deadVal =
      typeof d.adminOps?.deadJobCount === "number" ? d.adminOps.deadJobCount : null;

    const all: MetricCardDef[] = [
      // 待处理
      {
        id: "pending-cases",
        group: "todo",
        label: "待审案件",
        href: "/admin/moderation?status=pending_review",
        value: pendingVal,
        available: pendingVal !== null,
        alertCount: pendingVal ?? 0,
        alertTone: "warn",
        hint: d.oldestPendingAt ? `最久：${formatAdminDateTime(d.oldestPendingAt, d.timezone)}` : "进入内容审核队列",
        minRole: "moderator",
      },
      {
        id: "open-reports",
        group: "todo",
        label: "未决举报",
        href: "/admin/reports?status=reported",
        value: reportsVal,
        available: reportsVal !== null,
        alertCount: reportsVal ?? 0,
        alertTone: "danger",
        hint: "按风险与原因筛选处置",
        minRole: "moderator",
      },
      {
        id: "open-appeals",
        group: "todo",
        label: "待复核申诉",
        href: "/admin/appeals?status=submitted",
        value: appealsVal,
        available: appealsVal !== null,
        alertCount: appealsVal ?? 0,
        alertTone: "warn",
        hint: "原裁决者须自动回避",
        minRole: "admin",
      },
      {
        id: "unfulfilled-awards",
        group: "todo",
        label: "待履约奖品",
        href: "/admin/giveaways?state=fulfilling",
        value: awardsVal,
        available: awardsVal !== null,
        alertCount: awardsVal ?? 0,
        alertTone: "warn",
        hint: "实物与数字码履约进度",
        minRole: "admin",
      },

      // 社区动态
      {
        id: "today-topics",
        group: "activity",
        label: "今日新增主题",
        href: "/admin/moderation",
        value: topicsVal,
        available: topicsVal !== null,
        hint: d.todayNewComments !== undefined ? `今日回复 ${d.todayNewComments} 条` : "辖区实时统计",
        minRole: "moderator",
      },
      {
        id: "active-7d",
        group: "activity",
        label: "近 7 日活跃",
        href: hasAdminRole(role, "admin") ? "/admin/users" : "/admin/moderation",
        value: active7dVal,
        available: active7dVal !== null,
        hint: "活跃发帖与互动成员",
        minRole: "moderator",
      },
      {
        id: "actual-checkins",
        group: "activity",
        label: "今日实签人数",
        href: "/admin/growth",
        value: checkinsVal,
        available: checkinsVal !== null,
        hint: "不含补签与异常撤销",
        minRole: "admin",
      },
      {
        id: "valid-entries",
        group: "activity",
        label: "有效活动参与",
        href: "/admin/giveaways",
        value: entriesVal,
        available: entriesVal !== null,
        hint: "抽奖规则与库存核验",
        minRole: "admin",
      },

      // 系统运行（备份健康以跨全宽状态条独立展示，避免 4 列网格出现孤立换行）
      {
        id: "bounced-mails",
        group: "system",
        label: "退信/失败邮件",
        href: "/admin/mail?status=failed",
        value: bouncedVal,
        available: bouncedVal !== null,
        alertCount: bouncedVal ?? 0,
        alertTone: "danger",
        hint: "查看脱敏投递日志",
        minRole: "admin",
      },
      {
        id: "dead-jobs",
        group: "system",
        label: "死信任务积压",
        href: "/admin/jobs?status=dead",
        value: deadVal,
        available: deadVal !== null,
        alertCount: deadVal ?? 0,
        alertTone: "danger",
        hint: "管理员只读，所有者可重放",
        minRole: "admin",
      },
    ];
    return all.filter((c) => hasAdminRole(role, c.minRole));
  }, [appealCount, data, giveawayCount, queueCount, role]);

  const backupSummary = React.useMemo(() => {
    const bh = data?.backupHealth ?? null;
    const backupMinutes = bh?.backupAgeMinutes ?? data?.adminOps?.backupAgeMinutes ?? null;
    const scheduledMinutes = bh?.scheduledIntervalMinutes ?? null;
    const guaranteedRpoMinutes = bh?.guaranteedRpoMinutes ?? null;
    const diskPct = bh?.diskUsedPercent ?? null;
    const staleLimit = (scheduledMinutes ?? 24 * 60) * 1.5;
    const isStale = backupMinutes !== null && backupMinutes > staleLimit;
    const statusBadge = translateBackupStatus(bh?.lastStatus);
    const rpoBadge = translateRpoStatus(bh?.rpoGuaranteeStatus);
    const remoteBadge = translateRemoteStatus(bh?.remoteOffsiteStatus);
    const isCritical = bh?.lastStatus === "failed" || (diskPct !== null && diskPct >= 90);
    const isWarn =
      !isCritical &&
      (isStale ||
        bh?.remoteOffsiteStatus === "failed" ||
        bh?.rpoGuaranteeStatus === "exceeds_target_without_wal" ||
        (diskPct !== null && diskPct >= 80));

    return {
      bh,
      backupMinutes,
      scheduledMinutes,
      guaranteedRpoMinutes,
      diskPct,
      isStale,
      statusBadge,
      rpoBadge,
      remoteBadge,
      isCritical,
      isWarn,
      lastRef: bh?.lastBackupId ?? data?.adminOps?.lastBackupRef ?? null,
    };
  }, [data]);

  const grouped = React.useMemo(
    () =>
      GROUP_META.map((g) => ({
        ...g,
        items: cards.filter((c) => c.group === g.key),
      })).filter((g) => g.items.length > 0),
    [cards],
  );

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="运营概览"
        description={
          role === "moderator"
            ? "仅显示您当前在任辖区内的审核、举报与活跃指标。点击指标卡可直接进入对应筛选队列。"
            : "按待处理、社区动态与系统运行汇总全站状态。零值保持中性色，仅存在实际积压或异常时提示警示。"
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
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="of-panel space-y-2 p-5">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-16" />
              <Skeleton className="h-3.5 w-36" />
            </div>
          ))}
        </div>
      ) : grouped.length === 0 ? (
        <div className="of-panel">
          <EmptyState title="暂无可展示指标" description="当前角色没有匹配的概览数据。" />
        </div>
      ) : (
        <div className="space-y-6">
          {grouped.map((group) => (
            <section key={group.key} aria-labelledby={`overview-group-${group.key}`} className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2
                  id={`overview-group-${group.key}`}
                  className="m-0 text-[15px] font-semibold text-[var(--text)]"
                >
                  {group.title}
                </h2>
                <span className="text-[12px] text-[var(--muted)]">{group.desc}</span>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
                {group.items.map((card) => {
                  const hasAlert = Boolean(card.available && card.alertCount && card.alertCount > 0);
                  const valueClass = !card.available
                    ? "text-[16px] font-medium text-[var(--muted)]"
                    : hasAlert
                      ? card.alertTone === "danger"
                        ? "text-[28px] font-semibold text-[var(--danger)]"
                        : "text-[28px] font-semibold text-[var(--warn-text)]"
                      : "text-[28px] font-semibold text-[var(--text)]";

                  return (
                    <Link
                      key={card.id}
                      href={card.href}
                      className={`of-panel of-hover-surface group flex flex-col justify-between gap-2.5 p-4 no-underline focus-visible:outline-2 focus-visible:outline-[var(--focus)] focus-visible:outline-offset-2 ${
                        hasAlert
                          ? card.alertTone === "danger"
                            ? "border-[var(--danger-border)]"
                            : "border-[var(--warn-border)]"
                          : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-medium text-[var(--muted)]">
                          {card.label}
                        </span>
                        {hasAlert ? (
                          <Badge tone={card.badgeTone ?? (card.alertTone === "danger" ? "danger" : "warn")}>
                            {card.badgeLabel ?? (card.alertTone === "danger" ? "需关注" : "待处理")}
                          </Badge>
                        ) : card.badgeLabel ? (
                          <Badge tone={card.badgeTone ?? "neutral"}>{card.badgeLabel}</Badge>
                        ) : !card.available ? (
                          <span className="text-[12px] text-[var(--muted)]">暂不可用</span>
                        ) : null}
                      </div>

                      <div className={`of-num leading-9 ${valueClass}`}>
                        {card.available ? card.value ?? "—" : "—"}
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--muted)]">
                        <span className="truncate" title={card.hint}>
                          {card.hint}
                        </span>
                        <ArrowRight
                          className="h-3.5 w-3.5 shrink-0 transition-transform group-hover:translate-x-0.5"
                          strokeWidth={1.8}
                          aria-hidden="true"
                        />
                      </div>
                    </Link>
                  );
                })}
              </div>

              {group.key === "system" && hasAdminRole(role, "owner") ? (
                <div
                  role="region"
                  aria-label="备份健康状态条"
                  className={`of-panel w-full overflow-hidden p-4 ${
                    backupSummary.isCritical
                      ? "border-[var(--danger-border)]"
                      : backupSummary.isWarn
                        ? "border-[var(--warn-border)]"
                        : ""
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-semibold text-[var(--text)]">
                        备份健康
                      </span>
                      <Badge tone={backupSummary.statusBadge.tone}>
                        {backupSummary.statusBadge.label}
                      </Badge>
                      {backupSummary.isStale ? <Badge tone="warn">样本过期</Badge> : null}
                      <Badge tone={backupSummary.rpoBadge.tone}>
                        {backupSummary.rpoBadge.label}
                      </Badge>
                    </div>
                    <Link
                      href="/admin/storage"
                      className="inline-flex items-center gap-1 text-[13px] font-medium text-[var(--link)] no-underline hover:underline"
                    >
                      <span>查看存储与备份</span>
                      <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                    </Link>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-3 border-t border-[var(--border)] pt-3 text-[13px] sm:grid-cols-3 lg:grid-cols-5">
                    <div className="min-w-0">
                      <div className="text-[12px] text-[var(--muted)]">最近成功时间</div>
                      <div className="of-num mt-0.5 truncate font-medium text-[var(--text)]">
                        {backupSummary.bh?.lastSuccessAt
                          ? formatAdminDateTime(backupSummary.bh.lastSuccessAt, data?.timezone)
                          : "待配置"}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[12px] text-[var(--muted)]">计划间隔</div>
                      <div className="of-num mt-0.5 truncate font-medium text-[var(--text)]">
                        {backupSummary.scheduledMinutes !== null
                          ? formatMinutesShort(backupSummary.scheduledMinutes)
                          : "待配置"}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[12px] text-[var(--muted)]">样本年龄</div>
                      <div className="of-num mt-0.5 truncate font-medium text-[var(--text)]">
                        {backupSummary.backupMinutes !== null
                          ? formatMinutesShort(backupSummary.backupMinutes)
                          : "暂无"}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[12px] text-[var(--muted)]">异机同步</div>
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <Badge tone={backupSummary.remoteBadge.tone}>
                          {backupSummary.remoteBadge.label}
                        </Badge>
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[12px] text-[var(--muted)]">磁盘使用率</div>
                      <div className="of-num mt-0.5 truncate font-medium text-[var(--text)]">
                        {backupSummary.diskPct !== null ? `${backupSummary.diskPct}%` : "暂无"}
                      </div>
                    </div>
                  </div>

                  <details className="mt-3 border-t border-[var(--border)] pt-2.5 text-[12px] text-[var(--muted)]">
                    <summary className="cursor-pointer font-medium text-[var(--text)] select-none">
                      查看诊断说明与 RPO 口径
                    </summary>
                    <div className="mt-2 flex flex-col gap-1 leading-5">
                      <p className="m-0">
                        {backupSummary.bh?.rpoExplanation ||
                          "未接入定时备份状态文件，当前仅展示已记录的快照参考信息，不可作为持续 RPO 证明。"}
                      </p>
                      <p className="m-0 of-num">
                        可保证 RPO：
                        {backupSummary.guaranteedRpoMinutes !== null
                          ? formatMinutesShort(backupSummary.guaranteedRpoMinutes)
                          : "待配置"}
                        {backupSummary.lastRef ? ` · 最近快照：${backupSummary.lastRef}` : ""}
                        {backupSummary.bh?.source === "status_file"
                          ? " · 状态源：定时备份状态文件"
                          : backupSummary.bh?.source === "releases_fallback"
                            ? " · 状态源：发布快照回退"
                            : ""}
                      </p>
                    </div>
                  </details>
                </div>
              ) : null}
            </section>
          ))}
        </div>
      )}

      <section className="of-panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">
            常用入口
          </h2>
          {data?.todayDay ? (
            <span className="of-num text-[12px] text-[var(--muted)]">
              统计日期：{data.todayDay}（{data.timezone ?? "Asia/Shanghai"}）
            </span>
          ) : null}
        </div>
        <div className="mt-3.5 flex flex-wrap gap-2">
          <Link
            href="/admin/moderation"
            className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
          >
            内容审核
          </Link>
          <Link
            href="/admin/reports"
            className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
          >
            举报队列
          </Link>
          {hasAdminRole(role, "admin") ? (
            <>
              <Link
                href="/admin/appeals"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
              >
                申诉复核
              </Link>
              <Link
                href="/admin/users"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
              >
                用户管理
              </Link>
              <Link
                href="/admin/giveaways"
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3.5 text-[14px] text-[var(--text)] of-hover-surface"
              >
                抽奖活动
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
              版主任命
            </Link>
          ) : null}
        </div>
      </section>
    </div>
  );
}
