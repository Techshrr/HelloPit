"use client";

import * as React from "react";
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
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ADMIN_PAGE_SIZE, extractArray, formatShortDate } from "../format";

interface AuditRow {
  id: string;
  time: string;
  actorId: string | null;
  actorRole?: string;
  action: string;
  target: string;
  result: "ok" | "denied" | "error";
  requestId: string;
  reason?: string | null;
}

export function AuditView() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const target = searchParams.get("target") ?? "";
  const actor = searchParams.get("actor") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);

  const [data, setData] = React.useState<{ items: AuditRow[]; total: number }>({ items: [], total: 0 });
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ page: String(page) });
    if (target) sp.set("target", target);
    if (actor) sp.set("actor", actor);
    const res = await apiRequest<unknown>(`/api/admin/audit?${sp.toString()}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const parsed = extractArray<AuditRow>(res.data);
    setData({ items: parsed.items, total: parsed.total });
  }, [actor, page, target]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const totalPages = Math.max(1, Math.ceil(data.total / ADMIN_PAGE_SIZE));

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="不可变审计日志"
        description="只读检索后台所有敏感操作与拒绝记录。严禁修改审计内容，禁止采集完整正文或密钥。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      <form
        className="of-panel flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const sp = new URLSearchParams();
          const t = String(fd.get("target") ?? "").trim();
          const a = String(fd.get("actor") ?? "").trim();
          if (t) sp.set("target", t);
          if (a) sp.set("actor", a);
          router.replace(sp.toString() ? `/admin/audit?${sp.toString()}` : "/admin/audit");
        }}
      >
        <div className="w-56">
          <Field id="audit-target" label="目标对象标识">
            {(props) => <Input {...props} name="target" defaultValue={target} placeholder="如 user:12 / giveaway:3" />}
          </Field>
        </div>
        <div className="w-44">
          <Field id="audit-actor" label="操作者用户 ID">
            {(props) => <Input {...props} name="actor" defaultValue={actor} placeholder="十进制 ID" />}
          </Field>
        </div>
        <Button type="submit" variant="primary">检索</Button>
        <Button variant="ghost" onClick={() => router.replace("/admin/audit")}>重置</Button>
      </form>

      <section className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
          <span className="of-num">共 {data.total} 条记录</span>
          <DualPagination
            variant="top"
            page={page}
            totalPages={totalPages}
            basePath="/admin/audit"
            query={{ target, actor }}
          />
        </div>

        {error ? (
          <ErrorState
            title="加载审计日志失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && data.items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载审计记录…</div>
        ) : data.items.length === 0 ? (
          <EmptyState title="暂无匹配审计记录" description="请调整过滤条件后重试。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>时间</TableHead>
                <TableHead>操作者</TableHead>
                <TableHead>动作</TableHead>
                <TableHead>目标</TableHead>
                <TableHead>结果</TableHead>
                <TableHead>原因</TableHead>
                <TableHead>请求 ID</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {data.items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(row.time)}
                  </TableCell>
                  <TableCell className="of-num font-mono text-[13px]">
                    {row.actorId ? `#${row.actorId}` : "system"}
                  </TableCell>
                  <TableCell className="font-mono text-[13px]">{row.action}</TableCell>
                  <TableCell className="font-mono text-[13px]">{row.target}</TableCell>
                  <TableCell>
                    <Badge tone={row.result === "ok" ? "good" : row.result === "denied" ? "warn" : "danger"}>
                      {row.result}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-[260px] truncate text-[13px]">{row.reason ?? "—"}</TableCell>
                  <TableCell className="font-mono text-[12px] text-[var(--muted)]">{row.requestId}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {data.total > 0 ? (
          <DualPagination
            variant="bottom"
            page={page}
            totalPages={totalPages}
            basePath="/admin/audit"
            query={{ target, actor }}
          />
        ) : null}
      </section>
    </div>
  );
}
