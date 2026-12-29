"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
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
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import {
  ADMIN_PAGE_SIZE,
  CASE_KIND_LABELS,
  appealStatusLabel,
  appealStatusTone,
  formatShortDate,
  type AdminBadgeTone,
} from "../format";

function renderAppealStatusLabel(status: string): string {
  switch (status) {
    case "submitted":
      return "待复核";
    case "resolved":
      return "已裁决";
    default:
      return appealStatusLabel(status);
  }
}

function renderAppealStatusTone(status: string): AdminBadgeTone {
  switch (status) {
    case "submitted":
      return "warn";
    case "resolved":
      return "good";
    default:
      return appealStatusTone(status);
  }
}

interface AppealRow {
  id: string;
  caseId: string;
  caseKind: string;
  appellantId: string;
  statement: string;
  status: string;
  reviewerId: string | null;
  result: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AppealPage {
  items: AppealRow[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}

export function AppealsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const status = searchParams.get("status") ?? "";

  const [data, setData] = React.useState<AppealPage | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [selected, setSelected] = React.useState<AppealRow | null>(null);
  const [decision, setDecision] = React.useState<"uphold" | "overturn" | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ page: String(page) });
    if (status) sp.set("status", status);
    const res = await apiRequest<AppealPage>(`/api/admin/appeals?${sp.toString()}`, {
      method: "GET",
    });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setData(res.data);
  }, [page, status]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const updateStatus = (nextStatus: string) => {
    const sp = new URLSearchParams();
    if (nextStatus) sp.set("status", nextStatus);
    router.replace(sp.toString() ? `/admin/appeals?${sp.toString()}` : "/admin/appeals");
  };

  const handleResolve = async (reason: string) => {
    if (!selected || !decision) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest(`/api/admin/appeals/${selected.id}/resolve`, {
      method: "POST",
      body: { decision, reason },
      idempotencyKey: makeIdempotencyKey("appeal"),
    });
    setBusy(false);
    if (!res.ok) {
      if (res.status === 409) {
        setDialogError(`状态冲突（409）：${res.message}。请刷新列表后再试。`);
      } else {
        setDialogError(res.message);
      }
      return;
    }
    toast.push({
      title: decision === "overturn" ? "已改判并执行逆操作" : "已维持原裁决",
      tone: "success",
    });
    setDecision(null);
    setSelected(null);
    await load();
  };

  const items = data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? ADMIN_PAGE_SIZE)));

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="申诉复核"
        description="原裁决者强制回避，须由其他无利益冲突复核者裁决。改判将自动逆转可见性、信誉与限制。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      <div className="of-panel flex flex-wrap items-end gap-3 p-4">
        <div className="w-48">
          <Field id="appeal-status-filter" label="申诉状态">
            {(props) => (
              <Select
                {...props}
                value={status}
                onChange={(e) => updateStatus(e.target.value)}
              >
                <option value="">全部</option>
                <option value="submitted">待复核</option>
                <option value="reviewing">复核中</option>
                <option value="resolved">已裁决</option>
              </Select>
            )}
          </Field>
        </div>
      </div>

      <section className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
          <span className="of-num">共 {data?.total ?? 0} 条申诉</span>
          <DualPagination
            variant="top"
            page={page}
            totalPages={totalPages}
            basePath="/admin/appeals"
            query={{ status }}
          />
        </div>

        {error ? (
          <ErrorState
            title="加载申诉列表失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载申诉…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无申诉记录" description="当前筛选条件下没有待复核或历史申诉。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>申诉 ID</TableHead>
                <TableHead>关联案件</TableHead>
                <TableHead>申诉说明</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>结果</TableHead>
                <TableHead>提交时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="of-num whitespace-nowrap font-mono">#{row.id}</TableCell>
                  <TableCell className="of-num whitespace-nowrap">
                    <div>#{row.caseId}</div>
                    <div className="text-[12px] text-[var(--muted)]">
                      {CASE_KIND_LABELS[row.caseKind] ?? row.caseKind}
                    </div>
                  </TableCell>
                  <TableCell className="min-w-[200px] max-w-[360px]">
                    <p className="m-0 line-clamp-2 text-[13px] text-[var(--text)]" title={row.statement}>
                      {row.statement}
                    </p>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={renderAppealStatusTone(row.status)}>
                      {renderAppealStatusLabel(row.status)}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {row.result === "overturn" || row.result === "overturned"
                      ? "已改判"
                      : row.result === "uphold" || row.result === "upheld"
                        ? "维持原判"
                        : "—"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(row.createdAt)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {row.status !== "resolved" ? (
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setSelected(row);
                            setDecision("uphold");
                            setDialogError(null);
                          }}
                        >
                          维持
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            setSelected(row);
                            setDecision("overturn");
                            setDialogError(null);
                          }}
                        >
                          改判
                        </Button>
                      </div>
                    ) : (
                      <span className="text-[12px] text-[var(--muted)]">已结案</span>
                    )}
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
            basePath="/admin/appeals"
            query={{ status }}
          />
        ) : null}
      </section>

      <ReasonConfirmDialog
        open={Boolean(selected && decision)}
        onOpenChange={(open) => {
          if (!open) {
            setDecision(null);
            setSelected(null);
          }
        }}
        title={
          decision === "overturn"
            ? `改判申诉 #${selected?.id ?? ""}`
            : `维持原判 · 申诉 #${selected?.id ?? ""}`
        }
        targetSummary={`关联案件 #${selected?.caseId ?? ""}（申诉人 #${selected?.appellantId ?? ""}）`}
        impactCount={1}
        reversibleNote={
          decision === "overturn"
            ? "将恢复原内容可见性并逆转相关扣分与限制，不可随意撤销"
            : "维持原裁决并向申诉人发送通知"
        }
        destructive={decision === "overturn"}
        loading={busy}
        error={dialogError}
        confirmLabel={decision === "overturn" ? "确认改判" : "确认维持"}
        onConfirm={handleResolve}
      />
    </div>
  );
}
