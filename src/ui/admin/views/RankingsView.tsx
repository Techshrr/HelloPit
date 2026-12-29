"use client";

import * as React from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  ErrorState,
  Field,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import { formatAdminDateTime } from "../format";

type BoardKey = "level" | "checkin" | "contribution" | "activity";
type PeriodKey = "week" | "month" | "all";

const BOARDS: ReadonlyArray<{ key: BoardKey; label: string; description: string }> = [
  { key: "level", label: "等级榜", description: "按累计成长值与等级排序，仅统计全部时间" },
  { key: "checkin", label: "实签榜", description: "按真实签到累计天数与连签表现排序" },
  { key: "contribution", label: "贡献榜", description: "按发布主题、获赞与被采纳回答等贡献排序" },
  { key: "activity", label: "活跃榜", description: "按周期内综合社区互动活跃度排序" },
];

const PERIOD_LABELS: Record<PeriodKey, string> = {
  week: "本周（周榜）",
  month: "本月（月榜）",
  all: "全部时间（总榜）",
};

function boardLabel(board: BoardKey | undefined): string {
  if (!board) return "";
  return BOARDS.find((b) => b.key === board)?.label ?? board;
}

function formatRankingTimestamp(iso: string | null | undefined): string {
  if (!iso) return "尚未刷新";
  if (iso.startsWith("1970-01-01")) return "全部时间";
  const date = new Date(iso);
  if (!Number.isNaN(date.getTime()) && date.getTime() === 0) return "全部时间";
  return formatAdminDateTime(iso);
}

interface RankingBoardRow {
  board: BoardKey;
  enabled: boolean;
  rowCount: number;
  lastUpdatedAt: string | null;
}

interface RankingsState {
  featureEnabled?: boolean;
  boards?: RankingBoardRow[];
  excludedCounts?: {
    hiddenLevelUsers: number;
    optedOutUsers: number;
    inactiveUsers: number;
  };
}

export function RankingsView() {
  const toast = useToast();
  const [data, setData] = React.useState<RankingsState | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [toggleTarget, setToggleTarget] = React.useState<{ board: BoardKey; enabled: boolean } | null>(null);
  const [rebuildBoard, setRebuildBoard] = React.useState<BoardKey>("level");
  const [rebuildPeriod, setRebuildPeriod] = React.useState<PeriodKey>("all");
  const [rebuildOpen, setRebuildOpen] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<RankingsState>("/api/admin/rankings", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setData(res.data);
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const handleToggle = async (reason: string) => {
    if (!toggleTarget) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest("/api/admin/rankings", {
      method: "PUT",
      body: { board: toggleTarget.board, enabled: toggleTarget.enabled, reason },
      idempotencyKey: makeIdempotencyKey("rnkt"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({
      title: `${boardLabel(toggleTarget.board)}已${toggleTarget.enabled ? "开启" : "关闭"}`,
      tone: "success",
    });
    setToggleTarget(null);
    await load();
  };

  const handleRebuild = async (reason: string) => {
    setBusy(true);
    setDialogError(null);
    const period: PeriodKey = rebuildBoard === "level" ? "all" : rebuildPeriod;
    const res = await apiRequest("/api/admin/rankings/rebuild", {
      method: "POST",
      body: { board: rebuildBoard, period, reason },
      idempotencyKey: makeIdempotencyKey("rnkr"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({
      title: `已提交「${boardLabel(rebuildBoard)} · ${PERIOD_LABELS[period]}」重算任务`,
      tone: "success",
    });
    setRebuildOpen(false);
    await load();
  };

  const effectiveRebuildPeriod: PeriodKey = rebuildBoard === "level" ? "all" : rebuildPeriod;

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="榜单设置"
        description="控制单个排行榜的公开展示开关，并支持按榜单与统计周期触发幂等重算。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      {data && data.featureEnabled === false ? (
        <div
          role="status"
          className="rounded-[var(--radius-panel)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3 text-[13px] text-[var(--warn-text)]"
        >
          全站「社区排行榜」功能开关当前处于关闭状态，前台不会公开展示任何榜单。如需启用请前往{" "}
          <Link href="/admin/settings?section=features" className="font-semibold underline">
            站点设置 → 功能开关
          </Link>
          。
        </div>
      ) : null}

      {data?.excludedCounts ? (
        <div className="of-panel flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-[13px] text-[var(--muted)]">
          <span>
            已隐藏等级未入榜：<strong className="of-num text-[var(--text)]">{data.excludedCounts.hiddenLevelUsers}</strong> 人
          </span>
          <span>
            主动退出榜单：<strong className="of-num text-[var(--text)]">{data.excludedCounts.optedOutUsers}</strong> 人
          </span>
          <span>
            非活跃/受限排除：<strong className="of-num text-[var(--text)]">{data.excludedCounts.inactiveUsers}</strong> 人
          </span>
        </div>
      ) : null}

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载榜单状态失败"
            reason={error.message}
            requestId={error.requestId}
            action={
              <Button variant="secondary" onClick={() => void load()}>
                重试
              </Button>
            }
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载榜单状态…</div>
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>排行榜</TableHead>
                <TableHead>展示状态</TableHead>
                <TableHead numeric>入榜行数</TableHead>
                <TableHead>最近刷新时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {BOARDS.map((b) => {
                const entry = data?.boards?.find((x) => x.board === b.key);
                const enabled = entry ? entry.enabled : true;
                return (
                  <TableRow key={b.key}>
                    <TableCell>
                      <div className="font-medium text-[var(--text)]">{b.label}</div>
                      <div className="text-[12px] text-[var(--muted)]">{b.description}</div>
                    </TableCell>
                    <TableCell>
                      <Badge tone={enabled ? "good" : "neutral"}>{enabled ? "已开启" : "已关闭"}</Badge>
                    </TableCell>
                    <TableCell numeric>{entry?.rowCount ?? 0}</TableCell>
                    <TableCell className="text-[12px] text-[var(--muted)]">
                      {formatRankingTimestamp(entry?.lastUpdatedAt)}
                    </TableCell>
                    <TableCell>
                      <Button
                        variant={enabled ? "danger" : "primary"}
                        size="sm"
                        onClick={() => {
                          setDialogError(null);
                          setToggleTarget({ board: b.key, enabled: !enabled });
                        }}
                      >
                        {enabled ? "关闭榜单" : "开启榜单"}
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="of-panel space-y-4 p-5">
        <div>
          <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">手工重算榜单</h2>
          <p className="mt-1 mb-0 text-[13px] text-[var(--muted)]">
            重算任务按幂等队列后台执行，不会阻塞正常发帖与浏览。等级榜仅统计全部时间（总榜）。
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-48">
            <Field id="rb-board" label="目标榜单">
              {(props) => (
                <Select
                  {...props}
                  value={rebuildBoard}
                  onChange={(e) => {
                    const nextBoard = e.target.value as BoardKey;
                    setRebuildBoard(nextBoard);
                    if (nextBoard === "level") {
                      setRebuildPeriod("all");
                    }
                  }}
                >
                  {BOARDS.map((b) => (
                    <option key={b.key} value={b.key}>
                      {b.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="w-52">
            <Field id="rb-period" label="统计周期">
              {(props) => (
                <Select
                  {...props}
                  value={effectiveRebuildPeriod}
                  disabled={rebuildBoard === "level"}
                  onChange={(e) => setRebuildPeriod(e.target.value as PeriodKey)}
                >
                  <option value="week">本周（周榜）</option>
                  <option value="month">本月（月榜）</option>
                  <option value="all">全部时间（总榜）</option>
                </Select>
              )}
            </Field>
          </div>
          <Button
            variant="primary"
            onClick={() => {
              setDialogError(null);
              setRebuildOpen(true);
            }}
          >
            触发重算任务
          </Button>
        </div>
      </section>

      <ReasonConfirmDialog
        open={Boolean(toggleTarget)}
        onOpenChange={(open) => {
          if (!open) setToggleTarget(null);
        }}
        title={
          toggleTarget?.enabled
            ? `开启「${boardLabel(toggleTarget.board)}」`
            : `关闭「${boardLabel(toggleTarget?.board)}」`
        }
        targetSummary={boardLabel(toggleTarget?.board)}
        impactCount={1}
        reversibleNote="可随时重新切换榜单展示状态"
        destructive={!toggleTarget?.enabled}
        loading={busy}
        error={dialogError}
        onConfirm={handleToggle}
      />

      <ReasonConfirmDialog
        open={rebuildOpen}
        onOpenChange={setRebuildOpen}
        title="确认重算排行榜"
        targetSummary={`${boardLabel(rebuildBoard)} · ${PERIOD_LABELS[effectiveRebuildPeriod]}`}
        impactCount={1}
        reversibleNote="重算仅刷新榜单快照，不影响用户真实成长值与签到记录"
        destructive={false}
        loading={busy}
        error={dialogError}
        onConfirm={handleRebuild}
      />
    </div>
  );
}
