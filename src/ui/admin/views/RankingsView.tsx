"use client";

import * as React from "react";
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

const BOARDS: ReadonlyArray<{ key: BoardKey; label: string }> = [
  { key: "level", label: "等级榜" },
  { key: "checkin", label: "实签榜" },
  { key: "contribution", label: "贡献榜" },
  { key: "activity", label: "活跃榜" },
];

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
    toast.push({ title: "榜单开关已更新", tone: "success" });
    setToggleTarget(null);
    await load();
  };

  const handleRebuild = async (reason: string) => {
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest("/api/admin/rankings/rebuild", {
      method: "POST",
      body: { board: rebuildBoard, period: rebuildPeriod, reason },
      idempotencyKey: makeIdempotencyKey("rnkr"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({ title: "已提交榜单重算任务", tone: "success" });
    setRebuildOpen(false);
    await load();
  };

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="榜单设置"
        description="控制单个排行榜的公开展示开关，并支持按榜单与周期触发幂等重算。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载榜单状态失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载榜单状态…</div>
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>榜单</TableHead>
                <TableHead>状态</TableHead>
                <TableHead numeric>行数</TableHead>
                <TableHead>最近刷新</TableHead>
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
                      <div className="text-[12px] font-mono text-[var(--muted)]">{b.key}</div>
                    </TableCell>
                    <TableCell>
                      <Badge tone={enabled ? "good" : "neutral"}>{enabled ? "已开启" : "已关闭"}</Badge>
                    </TableCell>
                    <TableCell numeric>{entry?.rowCount ?? 0}</TableCell>
                    <TableCell className="text-[12px] text-[var(--muted)]">
                      {formatAdminDateTime(entry?.lastUpdatedAt)}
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
        <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">手工重算榜单</h2>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-44">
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
                  {BOARDS.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <div className="w-44">
            <Field id="rb-period" label="统计周期">
              {(props) => (
                <Select
                  {...props}
                  value={rebuildBoard === "level" ? "all" : rebuildPeriod}
                  disabled={rebuildBoard === "level"}
                  onChange={(e) => setRebuildPeriod(e.target.value as PeriodKey)}
                >
                  <option value="week">周榜（week）</option>
                  <option value="month">月榜（month）</option>
                  <option value="all">总榜（all）</option>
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
        title={toggleTarget?.enabled ? `开启「${toggleTarget.board}」榜` : `关闭「${toggleTarget?.board ?? ""}」榜`}
        targetSummary={toggleTarget?.board}
        impactCount={1}
        reversibleNote="可随时重新切换"
        destructive={!toggleTarget?.enabled}
        loading={busy}
        error={dialogError}
        onConfirm={handleToggle}
      />

      <ReasonConfirmDialog
        open={rebuildOpen}
        onOpenChange={setRebuildOpen}
        title="确认重算排行榜"
        targetSummary={`${rebuildBoard} / ${rebuildPeriod}`}
        impactCount={1}
        destructive={false}
        loading={busy}
        error={dialogError}
        onConfirm={handleRebuild}
      />
    </div>
  );
}
