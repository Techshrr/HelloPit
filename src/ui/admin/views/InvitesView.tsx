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
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import {
  ADMIN_PAGE_SIZE,
  extractArray,
  formatShortDate,
  fromDatetimeLocalValue,
  inviteStatusLabel,
  inviteStatusTone,
  toDatetimeLocalValue,
  userStatusLabel,
  userStatusTone,
} from "../format";

function renderUserStatusLabel(status: string): string {
  return status === "erased" ? "已注销" : userStatusLabel(status);
}

function renderWaitlistStatusLabel(status: string): string {
  switch (status) {
    case "pending":
      return "待验证";
    case "verified":
      return "待审批";
    case "approved":
      return "已批准";
    case "declined":
    case "rejected":
      return "已拒绝";
    default:
      return inviteStatusLabel(status);
  }
}

function renderWaitlistStatusTone(status: string) {
  switch (status) {
    case "verified":
      return "warn" as const;
    case "pending":
      return "neutral" as const;
    default:
      return inviteStatusTone(status);
  }
}

interface InviteRow {
  id: string;
  creatorId?: string;
  creatorUsername?: string | null;
  status: string;
  usedCount?: number;
  maxUses?: number;
  emailBound?: boolean;
  batchId?: string | null;
  expiresAt?: string;
  createdAt?: string;
}

interface WaitlistRow {
  id: string;
  maskedEmail?: string;
  reason?: string;
  status: string;
  createdAt?: string;
}

interface TreeChildNode {
  userId: string;
  username: string;
  displayName: string;
  status: string;
  redeemedAt: string;
}

interface TreeNode {
  userId: string;
  username: string;
  displayName: string;
  status: string;
  redeemedAt: string;
  children?: TreeChildNode[];
}

interface CreatedBatchCodes {
  batchId: string;
  items: Array<{ id: string; code: string; expiresAt: string }>;
}

export function InvitesView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const tab = (searchParams.get("tab") ?? "codes") as "codes" | "waitlist" | "tree";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);

  const [invites, setInvites] = React.useState<{ items: InviteRow[]; total: number }>({ items: [], total: 0 });
  const [waitlist, setWaitlist] = React.useState<{ items: WaitlistRow[]; total: number }>({ items: [], total: 0 });
  const [treeUserId, setTreeUserId] = React.useState(searchParams.get("userId") ?? "");
  const [treeRoot, setTreeRoot] = React.useState<{
    id: string;
    username: string;
    displayName: string;
    status: string;
  } | null>(null);
  const [treeData, setTreeData] = React.useState<TreeNode[] | null>(null);
  const [createdBatch, setCreatedBatch] = React.useState<CreatedBatchCodes | null>(null);

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [batchOpen, setBatchOpen] = React.useState(false);
  const [batchCount, setBatchCount] = React.useState("5");
  const [batchMaxUses, setBatchMaxUses] = React.useState("1");
  const [batchExpires, setBatchExpires] = React.useState("");
  const [batchError, setBatchError] = React.useState<string | null>(null);

  const [waitDecision, setWaitDecision] = React.useState<{ id: string; decision: "approve" | "decline" } | null>(null);
  const [decisionError, setDecisionError] = React.useState<string | null>(null);

  const switchTab = (next: "codes" | "waitlist" | "tree") => {
    const sp = new URLSearchParams({ tab: next });
    router.replace(`/admin/invites?${sp.toString()}`);
  };

  const load = React.useCallback(async () => {
    if (tab === "tree") return;
    setLoading(true);
    setError(null);
    if (tab === "codes") {
      const res = await apiRequest<unknown>(`/api/admin/invites?page=${page}`, { method: "GET" });
      setLoading(false);
      if (!res.ok) {
        setError({ message: res.message, requestId: res.requestId });
        return;
      }
      const parsed = extractArray<InviteRow>(res.data);
      setInvites({ items: parsed.items, total: parsed.total });
    } else {
      const res = await apiRequest<unknown>(`/api/admin/invites/waitlist?page=${page}`, { method: "GET" });
      setLoading(false);
      if (!res.ok) {
        setError({ message: res.message, requestId: res.requestId });
        return;
      }
      const parsed = extractArray<WaitlistRow>(res.data);
      setWaitlist({ items: parsed.items, total: parsed.total });
    }
  }, [page, tab]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const handleBatchCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBatchError(null);
    if (!batchExpires) {
      setBatchError("请选择过期时间");
      return;
    }
    setBusy(true);
    const res = await apiRequest<CreatedBatchCodes>("/api/admin/invites", {
      method: "POST",
      body: {
        count: Math.min(100, Math.max(1, Number(batchCount) || 1)),
        maxUses: Math.min(100, Math.max(1, Number(batchMaxUses) || 1)),
        expiresAt: fromDatetimeLocalValue(batchExpires),
      },
      idempotencyKey: makeIdempotencyKey("inv"),
    });
    setBusy(false);
    if (!res.ok) {
      setBatchError(res.message);
      return;
    }
    setCreatedBatch({
      batchId: res.data.batchId,
      items: Array.isArray(res.data.items) ? res.data.items : [],
    });
    toast.push({ title: `已生成 ${res.data.items?.length ?? 0} 个邀请码，请及时复制保存`, tone: "success" });
    setBatchOpen(false);
    await load();
  };

  const handleRevoke = async (id: string) => {
    setBusy(true);
    const res = await apiRequest(`/api/admin/invites/${id}`, {
      method: "DELETE",
      idempotencyKey: makeIdempotencyKey("invdel"),
    });
    setBusy(false);
    if (!res.ok) {
      toast.push({ title: res.message, tone: "danger" });
      return;
    }
    toast.push({ title: "已撤销该邀请码", tone: "success" });
    await load();
  };

  const handleWaitDecision = async (reason: string) => {
    if (!waitDecision) return;
    setBusy(true);
    setDecisionError(null);
    const res = await apiRequest("/api/admin/invites/waitlist", {
      method: "POST",
      body: { id: waitDecision.id, decision: waitDecision.decision, reason },
      idempotencyKey: makeIdempotencyKey("wl"),
    });
    setBusy(false);
    if (!res.ok) {
      setDecisionError(res.message);
      return;
    }
    toast.push({ title: waitDecision.decision === "approve" ? "已批准候补申请" : "已拒绝候补申请", tone: "success" });
    setWaitDecision(null);
    await load();
  };

  const handleCopyBatch = async () => {
    if (!createdBatch) return;
    const text = createdBatch.items.map((it) => it.code).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast.push({ title: "已复制全部邀请码", tone: "success" });
    } catch {
      toast.push({ title: "复制失败，请手动选中复制", tone: "warn" });
    }
  };

  const loadTree = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d+$/.test(treeUserId.trim())) {
      setError({ message: "请输入有效的十进制用户 ID" });
      return;
    }
    setLoading(true);
    setError(null);
    const res = await apiRequest<{
      rootUser?: { id: string; username: string; displayName: string; status: string };
      items?: TreeNode[];
    }>(`/api/admin/invites/tree?userId=${encodeURIComponent(treeUserId.trim())}&page=1`, {
      method: "GET",
    });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setTreeRoot(res.data.rootUser ?? null);
    setTreeData(Array.isArray(res.data.items) ? res.data.items : []);
  };

  const totalPages = Math.max(
    1,
    Math.ceil((tab === "codes" ? invites.total : waitlist.total) / ADMIN_PAGE_SIZE),
  );

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title="邀请与候补"
        description="管理批量邀请码、候补审批与两层邀请关系树。禁止因单点异常实施批量连坐。"
        actions={
          tab === "codes" ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
                <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>刷新</span>
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setBatchError(null);
                  const d = new Date(Date.now() + 30 * 86400_000);
                  setBatchExpires(toDatetimeLocalValue(d.toISOString()));
                  setBatchOpen(true);
                }}
              >
                <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                <span>批量生成邀请码</span>
              </Button>
            </>
          ) : null
        }
      />

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="邀请模块切换">
        {([
          { key: "codes", label: "邀请码列表" },
          { key: "waitlist", label: "候补审批" },
          { key: "tree", label: "两层邀请树" },
        ] as const).map((t) => (
          <Button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            variant={tab === t.key ? "primary" : "secondary"}
            size="sm"
            onClick={() => switchTab(t.key)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {tab === "tree" ? (
        <section className="of-panel space-y-4 p-5">
          <form className="flex flex-wrap items-end gap-3" onSubmit={loadTree}>
            <div className="w-60">
              <Field id="invite-tree-uid" label="根用户 ID" required>
                {(props) => (
                  <Input
                    {...props}
                    value={treeUserId}
                    onChange={(e) => setTreeUserId(e.target.value)}
                    placeholder="十进制用户 ID"
                  />
                )}
              </Field>
            </div>
            <Button type="submit" variant="primary" loading={loading}>查询两层关系</Button>
          </form>

          {treeRoot ? (
            <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)]">
              <span>
                根用户：<span className="font-medium">{treeRoot.displayName}</span>（@{treeRoot.username}，#{treeRoot.id}）
              </span>
              <Badge tone={userStatusTone(treeRoot.status)}>{renderUserStatusLabel(treeRoot.status)}</Badge>
            </div>
          ) : null}

          {error ? (
            <ErrorState title="查询邀请树失败" reason={error.message} requestId={error.requestId} />
          ) : treeData === null ? (
            <EmptyState title="输入用户 ID 查询" description="最多展示两层邀请关系，查看异常须遵循审计规范。" />
          ) : treeData.length === 0 ? (
            <EmptyState title="无下级邀请记录" description="该用户暂无已使用的两层邀请关系。" />
          ) : (
            <Table>
              <TableHeader>
                <tr>
                  <TableHead>用户 ID</TableHead>
                  <TableHead>账号</TableHead>
                  <TableHead numeric>层级</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>兑换时间</TableHead>
                </tr>
              </TableHeader>
              <TableBody>
                {treeData.map((n) => (
                  <React.Fragment key={n.userId}>
                    <TableRow>
                      <TableCell className="of-num font-mono">#{n.userId}</TableCell>
                      <TableCell>
                        <span className="font-medium">{n.displayName}</span>
                        <span className="ml-1.5 text-[12px] text-[var(--muted)]">@{n.username}</span>
                      </TableCell>
                      <TableCell numeric>第 1 层</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge tone={userStatusTone(n.status)}>{renderUserStatusLabel(n.status)}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                        {formatShortDate(n.redeemedAt)}
                      </TableCell>
                    </TableRow>
                    {(n.children ?? []).map((child) => (
                      <TableRow key={`${n.userId}-${child.userId}`} className="bg-[var(--bg)]/50">
                        <TableCell className="of-num whitespace-nowrap pl-8 font-mono text-[var(--muted)]">
                          ↳ #{child.userId}
                        </TableCell>
                        <TableCell>
                          <span>{child.displayName}</span>
                          <span className="ml-1.5 text-[12px] text-[var(--muted)]">@{child.username}</span>
                        </TableCell>
                        <TableCell numeric>第 2 层</TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge tone={userStatusTone(child.status)}>{renderUserStatusLabel(child.status)}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                          {formatShortDate(child.redeemedAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </React.Fragment>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      ) : tab === "codes" ? (
        <section className="space-y-4">
          {createdBatch ? (
            <div
              role="status"
              className="of-panel space-y-2 border-[var(--warn-border)] bg-[var(--warn-bg)] p-4 text-[13px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[var(--warn-text)]">
                  新生成批次 {createdBatch.batchId}（明文仅本次显示，数据库仅存摘要）
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="secondary" size="sm" onClick={() => void handleCopyBatch()}>
                    复制全部
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setCreatedBatch(null)}>
                    我已保存，关闭
                  </Button>
                </div>
              </div>
              <pre className="m-0 max-h-48 overflow-auto rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3 font-mono text-[13px] text-[var(--text)] select-all">
                {createdBatch.items.map((it) => it.code).join("\n")}
              </pre>
            </div>
          ) : null}

          <div className="of-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
            <span className="of-num">共 {invites.total} 条邀请码</span>
            <DualPagination variant="top" page={page} totalPages={totalPages} basePath="/admin/invites" query={{ tab }} />
          </div>
          {error ? (
            <ErrorState title="加载邀请码失败" reason={error.message} requestId={error.requestId} action={<Button variant="secondary" onClick={() => void load()}>重试</Button>} />
          ) : loading && invites.items.length === 0 ? (
            <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载邀请码…</div>
          ) : invites.items.length === 0 ? (
            <EmptyState title="暂无邀请码" description="点击右上角“批量生成邀请码”。" />
          ) : (
            <Table>
              <TableHeader>
                <tr>
                  <TableHead>ID</TableHead>
                  <TableHead>批次 / 创建者</TableHead>
                  <TableHead>绑定邮箱</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead numeric>已用 / 上限</TableHead>
                  <TableHead>过期时间</TableHead>
                  <TableHead>操作</TableHead>
                </tr>
              </TableHeader>
              <TableBody>
                {invites.items.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="of-num font-mono">#{row.id}</TableCell>
                    <TableCell className="text-[13px]">
                      <div className="font-mono text-[12px] text-[var(--text)]">{row.batchId ?? "个人/单发"}</div>
                      <div className="text-[12px] text-[var(--muted)]">
                        {row.creatorUsername ? `@${row.creatorUsername}` : `#${row.creatorId ?? "—"}`}
                      </div>
                    </TableCell>
                    <TableCell className="text-[13px] text-[var(--muted)]">
                      {row.emailBound ? "已绑定" : "未绑定"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge tone={inviteStatusTone(row.status)}>{inviteStatusLabel(row.status)}</Badge>
                    </TableCell>
                    <TableCell numeric>{row.usedCount ?? 0} / {row.maxUses ?? 1}</TableCell>
                    <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">{formatShortDate(row.expiresAt)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {row.status === "active" ? (
                        <Button variant="danger" size="sm" disabled={busy} onClick={() => void handleRevoke(row.id)}>
                          撤销
                        </Button>
                      ) : (
                        <span className="text-[12px] text-[var(--muted)]">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {invites.total > 0 ? (
            <DualPagination variant="bottom" page={page} totalPages={totalPages} basePath="/admin/invites" query={{ tab }} />
          ) : null}
          </div>
        </section>
      ) : (
        <section className="of-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
            <span className="of-num">共 {waitlist.total} 条候补申请</span>
            <DualPagination variant="top" page={page} totalPages={totalPages} basePath="/admin/invites" query={{ tab }} />
          </div>
          {error ? (
            <ErrorState title="加载候补列表失败" reason={error.message} requestId={error.requestId} action={<Button variant="secondary" onClick={() => void load()}>重试</Button>} />
          ) : loading && waitlist.items.length === 0 ? (
            <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载候补…</div>
          ) : waitlist.items.length === 0 ? (
            <EmptyState title="暂无候补申请" description="当前没有待审批的候补记录。" />
          ) : (
            <Table>
              <TableHeader>
                <tr>
                  <TableHead>ID</TableHead>
                  <TableHead>掩码邮箱</TableHead>
                  <TableHead>申请理由</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>时间</TableHead>
                  <TableHead>操作</TableHead>
                </tr>
              </TableHeader>
              <TableBody>
                {waitlist.items.map((w) => (
                  <TableRow key={w.id}>
                    <TableCell className="of-num font-mono">#{w.id}</TableCell>
                    <TableCell className="font-mono">{w.maskedEmail ?? "—"}</TableCell>
                    <TableCell className="max-w-[300px] truncate">{w.reason ?? "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge tone={renderWaitlistStatusTone(w.status)}>
                        {renderWaitlistStatusLabel(w.status)}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">{formatShortDate(w.createdAt)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {w.status === "verified" || w.status === "pending" ? (
                        <div className="flex gap-1.5">
                          <Button variant="primary" size="sm" onClick={() => { setDecisionError(null); setWaitDecision({ id: w.id, decision: "approve" }); }}>批准</Button>
                          <Button variant="danger" size="sm" onClick={() => { setDecisionError(null); setWaitDecision({ id: w.id, decision: "decline" }); }}>拒绝</Button>
                        </div>
                      ) : (
                        <span className="text-[12px] text-[var(--muted)]">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {waitlist.total > 0 ? (
            <DualPagination variant="bottom" page={page} totalPages={totalPages} basePath="/admin/invites" query={{ tab }} />
          ) : null}
        </section>
      )}

      <Dialog
        open={batchOpen}
        onOpenChange={setBatchOpen}
        title="批量生成邀请码"
        footer={
          <>
            <Button variant="secondary" onClick={() => setBatchOpen(false)}>取消</Button>
            <Button type="submit" form="batch-inv-form" variant="primary" loading={busy}>生成</Button>
          </>
        }
      >
        <form id="batch-inv-form" onSubmit={handleBatchCreate} className="space-y-4">
          {batchError ? (
            <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
              {batchError}
            </p>
          ) : null}
          <Field id="bi-count" label="生成数量（1–100）" required>
            {(props) => <Input {...props} type="number" min={1} max={100} value={batchCount} onChange={(e) => setBatchCount(e.target.value)} />}
          </Field>
          <Field id="bi-uses" label="单码最大使用次数（1–100）" required>
            {(props) => <Input {...props} type="number" min={1} max={100} value={batchMaxUses} onChange={(e) => setBatchMaxUses(e.target.value)} />}
          </Field>
          <Field id="bi-exp" label="过期时间" required>
            {(props) => <Input {...props} type="datetime-local" value={batchExpires} onChange={(e) => setBatchExpires(e.target.value)} />}
          </Field>
        </form>
      </Dialog>

      <ReasonConfirmDialog
        open={Boolean(waitDecision)}
        onOpenChange={(open) => {
          if (!open) setWaitDecision(null);
        }}
        title={waitDecision?.decision === "approve" ? "批准候补申请" : "拒绝候补申请"}
        targetSummary={`候补申请 #${waitDecision?.id ?? ""}`}
        impactCount={1}
        destructive={waitDecision?.decision === "decline"}
        loading={busy}
        error={decisionError}
        onConfirm={handleWaitDecision}
      />
    </div>
  );
}
