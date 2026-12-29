"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus, RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  Dialog,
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
  Textarea,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import {
  ADMIN_PAGE_SIZE,
  MOD_PERMISSION_LABELS,
  MOD_SCOPE_STATE_LABELS,
  formatShortDate,
  fromDatetimeLocalValue,
  toDatetimeLocalValue,
} from "../format";

interface ModScopeRow {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  categoryId: string;
  categorySlug: string;
  categoryName: string;
  state: string;
  permissions: string[];
  startsAt: string;
  endsAt: string;
  acceptUntil: string;
  acceptedAt: string | null;
  publicNote: string | null;
  reason: string | null;
}

interface ModScopesPage {
  items: ModScopeRow[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  total: number;
}

const ALL_PERMS = ["review", "lock", "report", "move", "pin", "feature", "resolve", "mute"] as const;

export function ModeratorsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const categoryIdFilter = searchParams.get("categoryId") ?? "";

  const [data, setData] = React.useState<ModScopesPage | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [inviteUserId, setInviteUserId] = React.useState("");
  const [inviteCategoryIds, setInviteCategoryIds] = React.useState("");
  const [invitePerms, setInvitePerms] = React.useState<string[]>(["review", "lock", "report"]);
  const [inviteStartsAt, setInviteStartsAt] = React.useState("");
  const [inviteEndsAt, setInviteEndsAt] = React.useState("");
  const [invitePublicNote, setInvitePublicNote] = React.useState("");
  const [inviteReason, setInviteReason] = React.useState("");
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [updateTarget, setUpdateTarget] = React.useState<{
    row: ModScopeRow;
    action: "reduce" | "renew" | "suspend" | "resume" | "revoke";
  } | null>(null);
  const [updateEndsAt, setUpdateEndsAt] = React.useState("");
  const [updatePerms, setUpdatePerms] = React.useState<string[]>([]);
  const [updateError, setUpdateError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ page: String(page) });
    if (categoryIdFilter) sp.set("categoryId", categoryIdFilter);
    const res = await apiRequest<ModScopesPage>(`/api/admin/moderators?${sp.toString()}`, {
      method: "GET",
    });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setData(res.data);
  }, [categoryIdFilter, page]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError(null);
    const catIds = inviteCategoryIds
      .split(/[\s,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!/^\d+$/.test(inviteUserId.trim()) || catIds.length === 0) {
      setInviteError("请填写有效的用户 ID 和至少一个分类 ID");
      return;
    }
    if (invitePerms.length === 0) {
      setInviteError("请至少勾选一项版主权限");
      return;
    }
    if (!inviteStartsAt || !inviteEndsAt) {
      setInviteError("请填写任期开始与结束时间");
      return;
    }
    if (inviteReason.trim().length < 5) {
      setInviteError("任命原因至少 5 个字符");
      return;
    }

    setBusy(true);
    const res = await apiRequest("/api/admin/moderators", {
      method: "POST",
      body: {
        userId: inviteUserId.trim(),
        categoryIds: catIds,
        permissions: invitePerms,
        startsAt: fromDatetimeLocalValue(inviteStartsAt),
        endsAt: fromDatetimeLocalValue(inviteEndsAt),
        ...(invitePublicNote.trim() ? { publicNote: invitePublicNote.trim() } : {}),
        reason: inviteReason.trim(),
      },
      idempotencyKey: makeIdempotencyKey("modinv"),
    });
    setBusy(false);
    if (!res.ok) {
      setInviteError(res.message);
      return;
    }
    toast.push({ title: "已发出分区版主任命邀请", tone: "success" });
    setInviteOpen(false);
    await load();
  };

  const handleUpdateConfirm = async (reason: string) => {
    if (!updateTarget) return;
    setBusy(true);
    setUpdateError(null);
    const body: Record<string, unknown> = {
      action: updateTarget.action,
      reason,
    };
    if (updateTarget.action === "renew" && updateEndsAt) {
      body.endsAt = fromDatetimeLocalValue(updateEndsAt);
    }
    if (updateTarget.action === "reduce") {
      body.permissions = updatePerms;
    }
    const res = await apiRequest(`/api/admin/moderators/${updateTarget.row.id}`, {
      method: "PATCH",
      body,
      idempotencyKey: makeIdempotencyKey("modupd"),
    });
    setBusy(false);
    if (!res.ok) {
      setUpdateError(res.message);
      return;
    }
    toast.push({ title: "版主任期状态已更新", tone: "success" });
    setUpdateTarget(null);
    await load();
  };

  const items = data?.items ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? ADMIN_PAGE_SIZE)));

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="版主任命与任期（仅所有者）"
        description="按分区授予有任期、最小权限的版主身份。版主需本人接受邀请并开启二步验证后方可履职。禁止与楼主身份合并授权。"
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>刷新</span>
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setInviteError(null);
                setInviteUserId("");
                setInviteCategoryIds("");
                setInvitePerms(["review", "lock", "report"]);
                setInvitePublicNote("");
                setInviteReason("");
                const now = new Date();
                const end = new Date(now.getTime() + 90 * 86400_000);
                setInviteStartsAt(toDatetimeLocalValue(now.toISOString()));
                setInviteEndsAt(toDatetimeLocalValue(end.toISOString()));
                setInviteOpen(true);
              }}
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>任命版主</span>
            </Button>
          </>
        }
      />

      <form
        className="of-panel flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const cid = String(fd.get("categoryId") ?? "").trim();
          router.replace(cid ? `/admin/moderators?categoryId=${encodeURIComponent(cid)}` : "/admin/moderators");
        }}
      >
        <div className="w-48">
          <Field id="mod-cat-filter" label="按分类 ID 筛选">
            {(props) => (
              <Input {...props} name="categoryId" defaultValue={categoryIdFilter} placeholder="留空显示全部" />
            )}
          </Field>
        </div>
        <Button type="submit" variant="primary">筛选</Button>
        {categoryIdFilter ? (
          <Button variant="ghost" onClick={() => router.replace("/admin/moderators")}>重置</Button>
        ) : null}
      </form>

      <section className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
          <span className="of-num">共 {data?.total ?? 0} 条授权记录</span>
          <DualPagination
            variant="top"
            page={page}
            totalPages={totalPages}
            basePath="/admin/moderators"
            query={{ categoryId: categoryIdFilter }}
          />
        </div>

        {error ? (
          <ErrorState
            title="加载版主记录失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && !data ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载版主授权…</div>
        ) : items.length === 0 ? (
          <EmptyState title="暂无版主授权记录" description="点击右上角“任命版主”发出分区邀请。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>用户</TableHead>
                <TableHead>辖区</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>权限矩阵</TableHead>
                <TableHead>任期</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="min-w-[140px]">
                    <div className="font-medium text-[var(--text)]">{row.displayName}</div>
                    <div className="text-[12px] text-[var(--muted)]">@{row.username}（#{row.userId}）</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div>{row.categoryName}</div>
                    <div className="text-[12px] text-[var(--muted)]">#{row.categoryId}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge
                      tone={
                        row.state === "active"
                          ? "good"
                          : row.state === "invited"
                            ? "warn"
                            : row.state === "suspended"
                              ? "danger"
                              : "neutral"
                      }
                    >
                      {MOD_SCOPE_STATE_LABELS[row.state] ?? row.state}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex max-w-[240px] flex-wrap gap-1">
                      {row.permissions.map((p) => (
                        <Badge key={p} tone="neutral">{MOD_PERMISSION_LABELS[p] ?? p}</Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    <div>{formatShortDate(row.startsAt)}</div>
                    <div>至 {formatShortDate(row.endsAt)}</div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="flex flex-wrap gap-1.5">
                      {row.state === "active" || row.state === "invited" ? (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setUpdateError(null);
                              setUpdatePerms(row.permissions);
                              setUpdateTarget({ row, action: "reduce" });
                            }}
                          >
                            缩权
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setUpdateError(null);
                              setUpdateEndsAt(toDatetimeLocalValue(row.endsAt));
                              setUpdateTarget({ row, action: "renew" });
                            }}
                          >
                            续期
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => {
                              setUpdateError(null);
                              setUpdateTarget({ row, action: "suspend" });
                            }}
                          >
                            暂停
                          </Button>
                        </>
                      ) : null}
                      {row.state === "suspended" ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setUpdateError(null);
                            setUpdateTarget({ row, action: "resume" });
                          }}
                        >
                          恢复
                        </Button>
                      ) : null}
                      {row.state !== "revoked" && row.state !== "expired" && row.state !== "declined" ? (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => {
                            setUpdateError(null);
                            setUpdateTarget({ row, action: "revoke" });
                          }}
                        >
                          撤销
                        </Button>
                      ) : null}
                    </div>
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
            basePath="/admin/moderators"
            query={{ categoryId: categoryIdFilter }}
          />
        ) : null}
      </section>

      <Dialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        title="发起分区版主任命邀请"
        description="任命须经近期二步认证。受邀用户需在规定时间内登录并确认接受。"
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setInviteOpen(false)}>取消</Button>
            <Button type="submit" form="invite-mod-form" variant="primary" loading={busy}>
              发送任命邀请
            </Button>
          </>
        }
      >
        <form id="invite-mod-form" onSubmit={handleInviteSubmit} className="space-y-4">
          {inviteError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {inviteError}
            </p>
          ) : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field id="inv-user-id" label="目标用户 ID" required>
              {(props) => (
                <Input {...props} value={inviteUserId} onChange={(e) => setInviteUserId(e.target.value)} placeholder="例如 12（可在用户管理查看）" />
              )}
            </Field>
            <Field id="inv-cat-ids" label="分类 ID（逗号分隔）" required>
              {(props) => (
                <Input {...props} value={inviteCategoryIds} onChange={(e) => setInviteCategoryIds(e.target.value)} placeholder="例如 1, 2" />
              )}
            </Field>
            <Field id="inv-starts" label="任期开始" required>
              {(props) => (
                <Input {...props} type="datetime-local" value={inviteStartsAt} onChange={(e) => setInviteStartsAt(e.target.value)} />
              )}
            </Field>
            <Field id="inv-ends" label="任期结束" required>
              {(props) => (
                <Input {...props} type="datetime-local" value={inviteEndsAt} onChange={(e) => setInviteEndsAt(e.target.value)} />
              )}
            </Field>
          </div>
          <div>
            <p className="mt-0 mb-2 text-[14px] font-medium text-[var(--text)]">权限矩阵（至少选一项）</p>
            <div className="flex flex-wrap gap-3">
              {ALL_PERMS.map((perm) => (
                <label key={perm} className="inline-flex items-center gap-1.5 text-[14px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={invitePerms.includes(perm)}
                    onChange={() =>
                      setInvitePerms((prev) =>
                        prev.includes(perm) ? prev.filter((x) => x !== perm) : [...prev, perm],
                      )
                    }
                    className="h-4 w-4"
                  />
                  <span>{MOD_PERMISSION_LABELS[perm] ?? perm}</span>
                </label>
              ))}
            </div>
          </div>
          <Field id="inv-public-note" label="公开公示备注（可选，最多 200 字）">
            {(props) => (
              <Input {...props} value={invitePublicNote} onChange={(e) => setInvitePublicNote(e.target.value)} maxLength={200} />
            )}
          </Field>
          <Field id="inv-reason" label="任命原因（5–500 字）" required>
            {(props) => (
              <Textarea {...props} rows={3} value={inviteReason} onChange={(e) => setInviteReason(e.target.value)} maxLength={500} />
            )}
          </Field>
        </form>
      </Dialog>

      <ReasonConfirmDialog
        open={Boolean(updateTarget)}
        onOpenChange={(open) => {
          if (!open) setUpdateTarget(null);
        }}
        title={
          updateTarget
            ? `${
                updateTarget.action === "reduce"
                  ? "缩减权限"
                  : updateTarget.action === "renew"
                    ? "续期任期"
                    : updateTarget.action === "suspend"
                      ? "暂停版主"
                      : updateTarget.action === "resume"
                        ? "恢复版主"
                        : "撤销任命"
              } · @${updateTarget.row.username}`
            : ""
        }
        targetSummary={updateTarget ? `${updateTarget.row.categoryName}（授权 #${updateTarget.row.id}）` : undefined}
        impactCount={1}
        reversibleNote={
          updateTarget?.action === "revoke"
            ? "撤销后须重新发出任命邀请"
            : "可后续再次调整任期或权限"
        }
        destructive={updateTarget?.action === "suspend" || updateTarget?.action === "revoke"}
        loading={busy}
        error={updateError}
        extraFields={
          updateTarget?.action === "renew" ? (
            <Field id="mod-renew-ends" label="新任期结束时间" required>
              {(props) => (
                <Input {...props} type="datetime-local" value={updateEndsAt} onChange={(e) => setUpdateEndsAt(e.target.value)} />
              )}
            </Field>
          ) : updateTarget?.action === "reduce" ? (
            <div className="space-y-2">
              <p className="m-0 text-[13px] font-medium text-[var(--text)]">保留的权限</p>
              <div className="flex flex-wrap gap-3">
                {ALL_PERMS.map((perm) => (
                  <label key={perm} className="inline-flex items-center gap-1.5 text-[14px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={updatePerms.includes(perm)}
                      onChange={() =>
                        setUpdatePerms((prev) =>
                          prev.includes(perm) ? prev.filter((x) => x !== perm) : [...prev, perm],
                        )
                      }
                      className="h-4 w-4"
                    />
                    <span>{MOD_PERMISSION_LABELS[perm] ?? perm}</span>
                  </label>
                ))}
              </div>
            </div>
          ) : null
        }
        onConfirm={handleUpdateConfirm}
      />
    </div>
  );
}
