"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { apiRequest } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  DualPagination,
  EmptyState,
  ErrorState,
  Field,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import {
  ADMIN_PAGE_SIZE,
  GIVEAWAY_STATE_LABELS,
  formatShortDate,
  giveawayEntryModeLabel,
  giveawayStateLabel,
  giveawayStateTone,
} from "../format";

const DRAW_STATE_LABELS: Record<string, string> = {
  frozen: "已冻结",
  drawing: "开奖中",
  committed: "已开奖",
  completed: "已完成",
  failed: "异常",
};

interface GiveawayRow {
  id: string;
  title: string;
  state: string;
  official: boolean;
  entryMode: string;
  ownerId: string;
  ownerUsername: string;
  startsAt: string;
  closesAt: string;
  drawAt: string;
  entryCount: number;
  unitCount: number;
  openCases: number;
  drawState: string | null;
}

interface GiveawaysPage {
  items: GiveawayRow[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}

export function GiveawaysView() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const state = searchParams.get("state") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);

  const [data, setData] = React.useState<GiveawaysPage | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ page: String(page) });
    if (state) sp.set("state", state);
    const res = await apiRequest<GiveawaysPage>(`/api/admin/giveaways?${sp.toString()}`, {
      method: "GET",
    });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setData(res.data);
  }, [page, state]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const items = data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? ADMIN_PAGE_SIZE)));

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="抽奖活动审核与运营"
        description="核验活动规则、库存锁定、截止快照与履约状态。主办人不得自审普通活动，管理员亦不可绕过利益冲突回避。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      <div className="of-panel flex flex-wrap items-end gap-3 p-4">
        <div className="w-48">
          <Field id="ga-state-filter" label="活动状态">
            {(props) => (
              <Select
                {...props}
                value={state}
                onChange={(e) => {
                  const next = e.target.value;
                  router.replace(next ? `/admin/giveaways?state=${next}` : "/admin/giveaways");
                }}
              >
                <option value="">全部</option>
                {Object.entries(GIVEAWAY_STATE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      </div>

      <section className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
          <span className="of-num">共 {data?.total ?? 0} 场活动</span>
          <DualPagination
            variant="top"
            page={page}
            totalPages={totalPages}
            basePath="/admin/giveaways"
            query={{ state }}
          />
        </div>

        {error ? (
          <ErrorState
            title="加载活动列表失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载活动…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无活动" description="当前筛选条件下没有抽奖活动。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>活动</TableHead>
                <TableHead>主办方</TableHead>
                <TableHead>方式</TableHead>
                <TableHead>状态</TableHead>
                <TableHead numeric>参与</TableHead>
                <TableHead numeric>奖品</TableHead>
                <TableHead numeric>未决争议</TableHead>
                <TableHead>开奖时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((g) => (
                <TableRow key={g.id}>
                  <TableCell className="min-w-[200px]">
                    <Link
                      href={`/admin/giveaways/${g.id}`}
                      className="font-medium text-[var(--link)] hover:underline"
                    >
                      {g.title}
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--muted)]">
                      <span>#{g.id}</span>
                      {g.official ? <Badge tone="link">官方</Badge> : null}
                      {g.drawState ? (
                        <Badge tone={g.drawState === "failed" ? "danger" : "neutral"}>
                          开奖：{DRAW_STATE_LABELS[g.drawState] ?? g.drawState}
                        </Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">@{g.ownerUsername}</TableCell>
                  <TableCell className="whitespace-nowrap">{giveawayEntryModeLabel(g.entryMode)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={giveawayStateTone(g.state)}>
                      {giveawayStateLabel(g.state)}
                    </Badge>
                  </TableCell>
                  <TableCell numeric>{g.entryCount}</TableCell>
                  <TableCell numeric>{g.unitCount}</TableCell>
                  <TableCell numeric>
                    {g.openCases > 0 ? (
                      <Badge tone="danger">{g.openCases}</Badge>
                    ) : (
                      <span>0</span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(g.drawAt)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Link
                      href={`/admin/giveaways/${g.id}`}
                      className="text-[13px] text-[var(--link)] hover:underline"
                    >
                      审核/对账
                    </Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {data && data.total > 0 ? (
          <DualPagination
            variant="bottom"
            page={page}
            totalPages={totalPages}
            basePath="/admin/giveaways"
            query={{ state }}
          />
        ) : null}
      </section>
    </div>
  );
}
