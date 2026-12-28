"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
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
import {
  ADMIN_PAGE_SIZE,
  formatShortDate,
  roleBadgeTone,
  roleLabel,
} from "../format";

interface UserRow {
  id: string;
  username: string;
  displayName: string;
  maskedEmail?: string | null;
  role: string;
  status: string;
  mfaEnabled?: boolean;
  reputation?: number;
  createdAt?: string;
}

interface UsersPage {
  items: UserRow[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}

export function UsersView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);

  // 注意：为避免邮箱出现在 URL 或访问日志中，搜索词仅放在内存中并通过 POST 提交
  const [query, setQuery] = React.useState("");
  const [submittedQuery, setSubmittedQuery] = React.useState("");
  const [data, setData] = React.useState<UsersPage | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const load = React.useCallback(async (q: string, p: number) => {
    setLoading(true);
    setError(null);
    const body: { query?: string; page: number } = { page: p };
    if (q.trim()) body.query = q.trim();
    const res = await apiRequest<UsersPage>("/api/admin/users/search", {
      method: "POST",
      body,
    });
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
      if (!cancelled) void load(submittedQuery, page);
    });
    return () => {
      cancelled = true;
    };
  }, [load, page, submittedQuery]);

  const items = data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? ADMIN_PAGE_SIZE)));

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="用户管理"
        description="支持按用户名或精确邮箱检索（通过 POST 提交防止邮箱进入访问日志）。默认仅显示掩码邮箱，不可查看密码或会话令牌。"
      />

      <form
        className="of-panel flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmittedQuery(query);
          if (page !== 1) router.replace("/admin/users");
          else void load(query, 1);
        }}
      >
        <div className="min-w-[260px] flex-1">
          <Field id="admin-user-search" label="用户名或精确邮箱">
            {(props) => (
              <Input
                {...props}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="留空浏览全部用户；邮箱仅走 POST 检索"
              />
            )}
          </Field>
        </div>
        <Button type="submit" variant="primary" loading={loading}>
          <Search className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          <span>检索</span>
        </Button>
        {submittedQuery ? (
          <Button
            variant="ghost"
            onClick={() => {
              setQuery("");
              setSubmittedQuery("");
              router.replace("/admin/users");
            }}
          >
            清空
          </Button>
        ) : null}
      </form>

      <section className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
          <span className="of-num">共 {data?.total ?? 0} 位用户</span>
          <DualPagination variant="top" page={page} totalPages={totalPages} basePath="/admin/users" />
        </div>

        {error ? (
          <ErrorState
            title="检索用户失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load(submittedQuery, page)}>重试</Button>}
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载用户列表…</div>
        ) : items.length === 0 ? (
          <EmptyState title="未找到匹配用户" description="请核对用户名或完整邮箱拼写后重试。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>ID</TableHead>
                <TableHead>用户名 / 昵称</TableHead>
                <TableHead>掩码邮箱</TableHead>
                <TableHead>角色</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>二步</TableHead>
                <TableHead numeric>信誉</TableHead>
                <TableHead>注册时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="of-num font-mono">#{u.id}</TableCell>
                  <TableCell>
                    <Link
                      href={`/admin/users/${u.id}`}
                      className="font-medium text-[var(--link)] hover:underline"
                    >
                      {u.displayName}
                    </Link>
                    <div className="text-[12px] text-[var(--muted)]">@{u.username}</div>
                  </TableCell>
                  <TableCell className="font-mono text-[13px] text-[var(--muted)]">
                    {u.maskedEmail ?? "—"}
                  </TableCell>
                  <TableCell>
                    <Badge tone={roleBadgeTone(u.role)}>{roleLabel(u.role)}</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge
                      tone={
                        u.status === "banned"
                          ? "danger"
                          : u.status === "restricted"
                            ? "warn"
                            : "good"
                      }
                    >
                      {u.status === "banned"
                        ? "封禁"
                        : u.status === "restricted"
                          ? "受限"
                          : u.status}
                    </Badge>
                  </TableCell>
                  <TableCell>{u.mfaEnabled ? "已开启" : "未开启"}</TableCell>
                  <TableCell numeric>{u.reputation ?? "—"}</TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(u.createdAt)}
                  </TableCell>
                  <TableCell>
                    <Link
                      href={`/admin/users/${u.id}`}
                      className="text-[13px] text-[var(--link)] hover:underline"
                    >
                      管理
                    </Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {data && data.total > 0 ? (
          <DualPagination variant="bottom" page={page} totalPages={totalPages} basePath="/admin/users" />
        ) : null}
      </section>
    </div>
  );
}
