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
import { ADMIN_PAGE_SIZE, extractArray, formatShortDate } from "../format";

const MAIL_TEMPLATES: ReadonlyArray<{ id: string; label: string }> = [
  { id: "site_claim", label: "站点认领" },
  { id: "verify_email", label: "验证邮箱" },
  { id: "existing_login", label: "已有账号登录提示" },
  { id: "reset_password", label: "重置密码" },
  { id: "provider_hint", label: "第三方登录提示" },
  { id: "setup_password", label: "首次设置密码" },
  { id: "change_email", label: "更换邮箱确认" },
  { id: "change_warning", label: "邮箱变更告警" },
  { id: "security_changed", label: "安全设置已变更" },
  { id: "welcome", label: "欢迎加入" },
  { id: "welcome_seed", label: "欢迎种子成员" },
  { id: "invite_sent", label: "邀请码已发送" },
  { id: "waitlist_verify", label: "候补邮箱验证" },
  { id: "waitlist_approved", label: "候补通过" },
  { id: "waitlist_declined", label: "候补未通过" },
  { id: "notification_reply", label: "回复通知" },
  { id: "notification_mention", label: "提及通知" },
  { id: "notification_accepted", label: "回答被采纳" },
  { id: "notification_featured", label: "内容被加精" },
  { id: "notification_subscribed", label: "关注主题更新" },
  { id: "digest", label: "定期摘要" },
  { id: "moderation_notice", label: "审核处置通知" },
  { id: "appeal_result", label: "申诉裁决结果" },
  { id: "invite_penalty_warning", label: "异常邀请警示" },
  { id: "export_ready", label: "数据导出就绪" },
  { id: "closure", label: "账号注销完成" },
  { id: "legal_update", label: "条款更新通知" },
  { id: "system_upgrade_report", label: "升级报告" },
  { id: "smtp_test", label: "SMTP 测试邮件" },
  { id: "level_up", label: "等级提升" },
  { id: "task_ready", label: "任务可领取" },
  { id: "giveaway_review", label: "活动审核通知" },
  { id: "giveaway_cancelled", label: "活动取消通知" },
  { id: "award_offer", label: "中奖领奖提醒" },
  { id: "award_reminder", label: "领奖过期提醒" },
  { id: "award_delivery", label: "奖品发放通知" },
  { id: "moderator_invite", label: "版主任命邀请" },
  { id: "moderator_scope_changed", label: "版主辖区变更" },
  { id: "topic_request_result", label: "楼主申请结果" },
  { id: "entry_status", label: "报名状态更新" },
  { id: "topic_permission", label: "主题关联确认" },
];

interface MailLogRow {
  id: string;
  template: string;
  maskedRecipient?: string;
  status: string;
  errorClass?: string | null;
  attempts?: number;
  createdAt?: string;
}

const MAIL_STATUS_LABELS: Record<string, string> = {
  queued: "待发送",
  sending: "发送中",
  accepted: "已接收",
  retry_wait: "等待重试",
  failed: "失败",
  unknown: "未知",
  suppressed: "已抑制",
  cancelled: "已取消",
};

const MAIL_ERROR_CLASS_LABELS: Record<string, string> = {
  AUTH_FAILED: "SMTP 认证失败",
  TIMEOUT: "连接或发送超时",
  CONNECTION_REFUSED: "SMTP 连接被拒绝",
  RATE_LIMITED: "触发频率限制",
  SUPPRESSED: "收件人处于抑制名单",
  PREF_OPTED_OUT: "用户已退订该通知",
  BOUNCE: "邮箱退信",
  INVALID_RECIPIENT: "收件地址无效",
  TEMP_ERROR: "上游临时错误",
  PERM_ERROR: "上游永久拒绝",
};

function formatMailErrorClass(code: string | null | undefined): string {
  if (!code) return "—";
  return MAIL_ERROR_CLASS_LABELS[code] ? `${MAIL_ERROR_CLASS_LABELS[code]}（${code}）` : code;
}

const MAIL_TEMPLATE_LABEL_MAP: Record<string, string> = Object.fromEntries(
  MAIL_TEMPLATES.map((t) => [t.id, t.label]),
);

export function MailView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const status = searchParams.get("status") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);

  const [selectedTpl, setSelectedTpl] = React.useState(MAIL_TEMPLATES[0]!.id);
  const [preview, setPreview] = React.useState<{ subject?: string; text?: string; html?: string } | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState<string | null>(null);

  const [logs, setLogs] = React.useState<{ items: MailLogRow[]; total: number }>({ items: [], total: 0 });
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);

  const [retryId, setRetryId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const loadLogs = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ page: String(page) });
    if (status) sp.set("status", status);
    const res = await apiRequest<unknown>(`/api/admin/mail/logs?${sp.toString()}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const parsed = extractArray<MailLogRow>(res.data);
    setLogs({ items: parsed.items, total: parsed.total });
  }, [page, status]);

  React.useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void loadLogs();
    });
    return () => {
      cancelled = true;
    };
  }, [loadLogs]);

  const handlePreview = async () => {
    setPreviewLoading(true);
    setPreviewError(null);
    const res = await apiRequest<{ subject?: string; text?: string; html?: string }>("/api/admin/mail/preview", {
      method: "POST",
      body: { template: selectedTpl },
    });
    setPreviewLoading(false);
    if (!res.ok) {
      setPreviewError(res.message);
      return;
    }
    setPreview(res.data);
  };

  const handleRetry = async (reason: string) => {
    if (!retryId) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest<{ status?: string; reason?: string }>(`/api/admin/mail/${retryId}/retry`, {
      method: "POST",
      body: { reason },
      idempotencyKey: makeIdempotencyKey("mretry"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    if (res.data.status === "cancelled") {
      const why =
        res.data.reason === "PREF_OPTED_OUT"
          ? "用户已退订该可选通知，已按偏好抑制"
          : res.data.reason === "SUPPRESSED"
            ? "收件人位于抑制名单，已拦截发送"
            : (res.data.reason ?? "任务已拦截取消");
      toast.push({ title: `重试被拦截：${why}`, tone: "warn" });
    } else {
      toast.push({ title: "已重新入队投递", tone: "success" });
    }
    setRetryId(null);
    await loadLogs();
  };

  const totalPages = Math.max(1, Math.ceil(logs.total / ADMIN_PAGE_SIZE));

  return (
    <div className="space-y-5">
      <AdminPageHeader
        title="邮件模板与日志"
        description={`支持全部 ${MAIL_TEMPLATES.length} 个系统邮件模板的虚拟数据预览与掩码投递日志重试，严禁查看安全令牌或原始邮件正文。`}
        actions={
          <Button variant="secondary" size="sm" onClick={() => void loadLogs()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新日志</span>
          </Button>
        }
      />

      <section className="of-panel space-y-4 p-5">
        <h2 className="m-0 text-[16px] font-semibold text-[var(--text)]">
          模板预览（共 {MAIL_TEMPLATES.length} 个）
        </h2>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[260px] flex-1 max-w-md">
            <Field id="mail-tpl-select" label="选择邮件模板">
              {(props) => (
                <Select {...props} value={selectedTpl} onChange={(e) => setSelectedTpl(e.target.value)}>
                  {MAIL_TEMPLATES.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Button variant="primary" onClick={() => void handlePreview()} loading={previewLoading}>
            渲染虚拟预览
          </Button>
        </div>

        {previewError ? (
          <p role="alert" className="m-0 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-[13px] text-[var(--danger)]">
            {previewError}
          </p>
        ) : preview ? (
          <div className="space-y-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[14px] font-semibold text-[var(--text)]">
                主题：{preview.subject ?? "（无主题）"}
              </div>
              <Badge tone="neutral">虚拟样例预览</Badge>
            </div>
            <pre className="m-0 whitespace-pre-wrap break-words font-sans text-[13px] leading-6 text-[var(--text)]">
              {preview.text ?? "（无纯文本预览）"}
            </pre>
          </div>
        ) : (
          <p className="m-0 text-[13px] text-[var(--muted)]">
            选择任意系统邮件模板后点击「渲染虚拟预览」，即可查看脱敏样例主题与纯文本正文。
          </p>
        )}
      </section>

      <section className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border)] p-4">
          <div className="w-48">
            <Field id="mail-log-status" label="投递状态筛选">
              {(props) => (
                <Select
                  {...props}
                  value={status}
                  onChange={(e) => {
                    const next = e.target.value;
                    router.replace(next ? `/admin/mail?status=${next}` : "/admin/mail");
                  }}
                >
                  <option value="">全部状态</option>
                  <option value="queued">待发送</option>
                  <option value="sending">发送中</option>
                  <option value="accepted">已接收</option>
                  <option value="retry_wait">等待重试</option>
                  <option value="failed">失败</option>
                  <option value="unknown">未知</option>
                  <option value="suppressed">已抑制</option>
                  <option value="cancelled">已取消</option>
                </Select>
              )}
            </Field>
          </div>
          <DualPagination variant="top" page={page} totalPages={totalPages} basePath="/admin/mail" query={{ status }} />
        </div>

        {error ? (
          <ErrorState title="加载投递日志失败" reason={error.message} requestId={error.requestId} action={<Button variant="secondary" onClick={() => void loadLogs()}>重试</Button>} />
        ) : loading && logs.items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载投递日志…</div>
        ) : logs.items.length === 0 ? (
          <EmptyState title="暂无投递日志" description="当前筛选条件下无邮件投递记录。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>ID</TableHead>
                <TableHead>模板</TableHead>
                <TableHead>掩码收件人</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>失败分类</TableHead>
                <TableHead numeric>尝试</TableHead>
                <TableHead>时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {logs.items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="of-num font-mono">#{row.id}</TableCell>
                  <TableCell className="text-[13px]">
                    <span>{MAIL_TEMPLATE_LABEL_MAP[row.template] ?? row.template}</span>
                  </TableCell>
                  <TableCell className="font-mono text-[13px] text-[var(--muted)]">{row.maskedRecipient ?? "—"}</TableCell>
                  <TableCell>
                    <Badge
                      tone={
                        row.status === "accepted"
                          ? "good"
                          : row.status === "failed"
                            ? "danger"
                            : row.status === "suppressed" || row.status === "cancelled"
                              ? "neutral"
                              : "warn"
                      }
                    >
                      {MAIL_STATUS_LABELS[row.status] ?? row.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-[12px] text-[var(--muted)]">
                    {formatMailErrorClass(row.errorClass)}
                  </TableCell>
                  <TableCell numeric>{row.attempts ?? 1}</TableCell>
                  <TableCell className="text-[12px] text-[var(--muted)]">{formatShortDate(row.createdAt)}</TableCell>
                  <TableCell>
                    {row.status === "failed" || row.status === "retry_wait" || row.status === "unknown" ? (
                      <Button variant="secondary" size="sm" onClick={() => { setDialogError(null); setRetryId(row.id); }}>
                        重试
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

        {logs.total > 0 ? (
          <DualPagination variant="bottom" page={page} totalPages={totalPages} basePath="/admin/mail" query={{ status }} />
        ) : null}
      </section>

      <ReasonConfirmDialog
        open={Boolean(retryId)}
        onOpenChange={(open) => {
          if (!open) setRetryId(null);
        }}
        title={`重试邮件投递 #${retryId ?? ""}`}
        targetSummary={`邮件日志 #${retryId ?? ""}`}
        impactCount={1}
        destructive={false}
        loading={busy}
        error={dialogError}
        onConfirm={handleRetry}
      />
    </div>
  );
}
