"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Select,
  useToast,
} from "@/ui/primitives";
import { AdminPageHeader } from "../AdminPageHeader";
import { ReasonConfirmDialog } from "../ReasonConfirmDialog";
import {
  formatAdminDateTime,
  roleBadgeTone,
  roleLabel,
  userStatusLabel,
  userStatusTone,
} from "../format";

function renderUserStatusLabel(status: string): string {
  return status === "erased" ? "已注销" : userStatusLabel(status);
}
import { hasAdminRole, type AdminRole } from "../nav";

interface UserDetail {
  id: string;
  username: string;
  displayName: string;
  maskedEmail?: string | null;
  role: string;
  status: string;
  mfaEnabled?: boolean;
  reputation?: number;
  activeSessionsCount?: number;
  createdAt?: string;
  badges?: Array<{ id: string; slug: string; name: string }>;
}

type UserActionType =
  | "restrict"
  | "unrestrict"
  | "ban"
  | "unban"
  | "revokeSessions"
  | "adjustReputation";

export function UserDetailView({ userId, actorRole }: { userId: string; actorRole: AdminRole }) {
  const toast = useToast();
  const [user, setUser] = React.useState<UserDetail | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [pendingAction, setPendingAction] = React.useState<
    | { kind: "user"; action: UserActionType; title: string; destructive: boolean; reversibleNote: string }
    | { kind: "role" }
    | { kind: "badge"; enabled: boolean }
    | null
  >(null);
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const [repDelta, setRepDelta] = React.useState("0");
  const [untilDate, setUntilDate] = React.useState("");
  const [newRole, setNewRole] = React.useState<"user" | "admin" | "owner">("user");
  const [badgeId, setBadgeId] = React.useState("");

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<UserDetail>(`/api/admin/users/${userId}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setUser(res.data);
    if (res.data.role === "user" || res.data.role === "admin" || res.data.role === "owner") {
      setNewRole(res.data.role);
    }
  }, [userId]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const handleConfirm = async (reason: string) => {
    if (!pendingAction || !user) return;
    setBusy(true);
    setDialogError(null);

    if (pendingAction.kind === "user") {
      const params: Record<string, unknown> = {};
      if (pendingAction.action === "adjustReputation") {
        const delta = Number(repDelta);
        if (!Number.isInteger(delta) || delta === 0 || delta < -500 || delta > 500) {
          setBusy(false);
          setDialogError("信誉调整值须为 -500 至 500 之间的非零整数");
          return;
        }
        params.delta = delta;
      }
      if ((pendingAction.action === "restrict" || pendingAction.action === "ban") && untilDate) {
        const parsed = new Date(untilDate);
        if (!Number.isNaN(parsed.getTime())) params.until = parsed.toISOString();
      }
      const res = await apiRequest(`/api/admin/users/${user.id}/action`, {
        method: "POST",
        body: {
          action: pendingAction.action,
          reason,
          ...(Object.keys(params).length > 0 ? { params } : {}),
        },
        idempotencyKey: makeIdempotencyKey("uact"),
      });
      setBusy(false);
      if (!res.ok) {
        setDialogError(res.message);
        return;
      }
    } else if (pendingAction.kind === "role") {
      const res = await apiRequest(`/api/admin/users/${user.id}/role`, {
        method: "PUT",
        body: {
          role: newRole,
          scopeIds: [],
          reason,
        },
        idempotencyKey: makeIdempotencyKey("urole"),
      });
      setBusy(false);
      if (!res.ok) {
        setDialogError(res.message);
        return;
      }
    } else {
      if (!/^\d+$/.test(badgeId.trim())) {
        setBusy(false);
        setDialogError("请填写有效的徽章 ID（正整数编号）");
        return;
      }
      const res = await apiRequest(`/api/admin/users/${user.id}/badges`, {
        method: "PUT",
        body: {
          badgeId: badgeId.trim(),
          enabled: pendingAction.enabled,
          reason,
        },
        idempotencyKey: makeIdempotencyKey("ubadge"),
      });
      setBusy(false);
      if (!res.ok) {
        setDialogError(res.message);
        return;
      }
    }

    toast.push({ title: "用户处置已生效并记录审计", tone: "success" });
    setPendingAction(null);
    await load();
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-2 text-[13px]">
        <Link href="/admin/users" className="inline-flex items-center gap-1 text-[var(--link)] hover:underline">
          <ArrowLeft className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
          <span>返回用户列表</span>
        </Link>
      </div>

      <AdminPageHeader
        title={user ? `${user.displayName}（@${user.username}）` : `用户 #${userId}`}
        description="受限账号详情视图：不可查看密码哈希、会话令牌或完整私密导出。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      {error ? (
        <div className="of-panel">
          <ErrorState
            title="加载用户详情失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        </div>
      ) : loading && !user ? (
        <div className="of-panel p-8 text-center text-[14px] text-[var(--muted)]">正在加载用户详情…</div>
      ) : !user ? (
        <div className="of-panel">
          <EmptyState title="用户不存在" description="请返回用户列表重新检索。" />
        </div>
      ) : (
        <>
          <section className="of-panel p-5">
            <h2 className="mt-0 mb-3 text-[16px] font-semibold text-[var(--text)]">基础信息</h2>
            <dl className="grid grid-cols-1 gap-3 text-[14px] sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-[12px] text-[var(--muted)]">用户 ID</dt>
                <dd className="of-num m-0 font-mono">#{user.id}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--muted)]">掩码邮箱</dt>
                <dd className="m-0 font-mono">{user.maskedEmail ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--muted)]">角色</dt>
                <dd className="m-0"><Badge tone={roleBadgeTone(user.role)}>{roleLabel(user.role)}</Badge></dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--muted)]">账号状态</dt>
                <dd className="m-0">
                  <Badge tone={userStatusTone(user.status)}>
                    {renderUserStatusLabel(user.status)}
                  </Badge>
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--muted)]">二步验证</dt>
                <dd className="m-0">{user.mfaEnabled ? "已开启" : "未开启"}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--muted)]">信誉值</dt>
                <dd className="of-num m-0">{user.reputation ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--muted)]">活跃会话数</dt>
                <dd className="of-num m-0">{user.activeSessionsCount ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-[12px] text-[var(--muted)]">注册时间</dt>
                <dd className="m-0">{formatAdminDateTime(user.createdAt)}</dd>
              </div>
            </dl>
          </section>

          <section className="of-panel space-y-4 p-5">
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">账号处置与会话安全</h2>
            <p className="m-0 text-[13px] text-[var(--muted)]">
              封禁、角色变更等高危操作要求 5 分钟内已完成二次认证。最后一个所有者禁止降级或封禁。
            </p>
            <div className="flex flex-wrap gap-2.5">
              <Button
                variant="secondary"
                onClick={() => {
                  setDialogError(null);
                  setUntilDate("");
                  setPendingAction({
                    kind: "user",
                    action: "restrict",
                    title: "限制发言/互动",
                    destructive: true,
                    reversibleNote: "可随时通过“解除限制”恢复",
                  });
                }}
              >
                限制账号
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setDialogError(null);
                  setPendingAction({
                    kind: "user",
                    action: "unrestrict",
                    title: "解除账号限制",
                    destructive: false,
                    reversibleNote: "立即恢复一般互动权限",
                  });
                }}
              >
                解除限制
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setDialogError(null);
                  setUntilDate("");
                  setPendingAction({
                    kind: "user",
                    action: "ban",
                    title: "封禁账号",
                    destructive: true,
                    reversibleNote: "可通过“解除封禁”恢复，封禁期间撤销一般会话",
                  });
                }}
              >
                封禁
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setDialogError(null);
                  setPendingAction({
                    kind: "user",
                    action: "unban",
                    title: "解除封禁",
                    destructive: false,
                    reversibleNote: "恢复用户登录与访问能力",
                  });
                }}
              >
                解封
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setDialogError(null);
                  setPendingAction({
                    kind: "user",
                    action: "revokeSessions",
                    title: "撤销全部登录设备",
                    destructive: true,
                    reversibleNote: "用户需重新登录所有设备",
                  });
                }}
              >
                撤销全部设备
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setDialogError(null);
                  setRepDelta("0");
                  setPendingAction({
                    kind: "user",
                    action: "adjustReputation",
                    title: "调整信誉账",
                    destructive: true,
                    reversibleNote: "可通过再次记录反向信誉调整冲正",
                  });
                }}
              >
                信誉调账
              </Button>
            </div>
          </section>

          <section className="of-panel space-y-4 p-5">
            <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">徽章授收</h2>
            {user.badges && user.badges.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {user.badges.map((b) => (
                  <Badge key={b.id} tone="link">
                    #{b.id} {b.name}（{b.slug}）
                  </Badge>
                ))}
              </div>
            ) : (
              <p className="m-0 text-[13px] text-[var(--muted)]">暂无已持有徽章记录。</p>
            )}
            <div className="flex flex-wrap items-end gap-2.5">
              <div className="w-48">
                <Field id="user-badge-id" label="徽章 ID">
                  {(props) => (
                    <Input
                      {...props}
                      value={badgeId}
                      onChange={(e) => setBadgeId(e.target.value)}
                      placeholder="例如 1"
                    />
                  )}
                </Field>
              </div>
              <Button
                variant="primary"
                onClick={() => {
                  setDialogError(null);
                  setPendingAction({ kind: "badge", enabled: true });
                }}
              >
                授予徽章
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setDialogError(null);
                  setPendingAction({ kind: "badge", enabled: false });
                }}
              >
                回收徽章
              </Button>
            </div>
          </section>

          {hasAdminRole(actorRole, "owner") ? (
            <section className="of-panel space-y-4 p-5">
              <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
                全局角色变更（仅所有者）
              </h2>
              <p className="m-0 text-[13px] text-[var(--muted)]">
                此入口仅调整全局角色（普通成员 / 管理员 / 所有者）。分区版主任命与任期请前往{" "}
                <Link href="/admin/moderators" className="text-[var(--link)] hover:underline">
                  版主任命
                </Link>
                。角色变更将立即撤销目标用户所有会话。
              </p>
              <div className="flex flex-wrap items-end gap-3">
                <div className="w-48">
                  <Field id="user-global-role" label="目标全局角色">
                    {(props) => (
                      <Select
                        {...props}
                        value={newRole}
                        onChange={(e) => setNewRole(e.target.value as "user" | "admin" | "owner")}
                      >
                        <option value="user">普通成员</option>
                        <option value="admin">管理员</option>
                        <option value="owner">所有者</option>
                      </Select>
                    )}
                  </Field>
                </div>
                <Button
                  variant="danger"
                  onClick={() => {
                    setDialogError(null);
                    setPendingAction({ kind: "role" });
                  }}
                >
                  变更全局角色
                </Button>
              </div>
            </section>
          ) : null}
        </>
      )}

      <ReasonConfirmDialog
        open={Boolean(pendingAction)}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
        title={
          pendingAction?.kind === "user"
            ? pendingAction.title
            : pendingAction?.kind === "role"
              ? `变更全局角色为「${roleLabel(newRole)}」`
              : pendingAction?.kind === "badge"
                ? pendingAction.enabled
                  ? "授予徽章"
                  : "回收徽章"
                : ""
        }
        targetSummary={user ? `@${user.username}（#${user.id}）` : `#${userId}`}
        impactCount={1}
        reversibleNote={
          pendingAction?.kind === "user"
            ? pendingAction.reversibleNote
            : pendingAction?.kind === "role"
              ? "角色变更会立即撤销目标用户当前会话，且最后一个所有者不可降级"
              : "可随时反向授予或回收"
        }
        destructive={pendingAction?.kind === "user" ? pendingAction.destructive : true}
        loading={busy}
        error={dialogError}
        extraFields={
          pendingAction?.kind === "user" && pendingAction.action === "adjustReputation" ? (
            <Field id="rep-delta" label="信誉增减值（-500 至 500 非零整数）" required>
              {(props) => (
                <Input
                  {...props}
                  type="number"
                  min={-500}
                  max={500}
                  value={repDelta}
                  onChange={(e) => setRepDelta(e.target.value)}
                />
              )}
            </Field>
          ) : pendingAction?.kind === "user" &&
            (pendingAction.action === "restrict" || pendingAction.action === "ban") ? (
            <Field id="action-until" label="到期时间（留空为长期）">
              {(props) => (
                <Input
                  {...props}
                  type="datetime-local"
                  value={untilDate}
                  onChange={(e) => setUntilDate(e.target.value)}
                />
              )}
            </Field>
          ) : null
        }
        onConfirm={handleConfirm}
      />
    </div>
  );
}
