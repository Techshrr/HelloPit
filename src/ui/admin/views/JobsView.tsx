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
import { hasAdminRole, type AdminRole } from "../nav";
import {
  ADMIN_PAGE_SIZE,
  extractArray,
  formatShortDate,
  jobStatusLabel,
  jobStatusTone,
  type AdminBadgeTone,
} from "../format";

const JOB_KIND_LABELS: Record<string, string> = {
  // 邮件与账号生命周期
  "mail.send": "发送邮件",
  "mail.requested": "邮件发送请求",
  "mail.welcome": "新用户欢迎邮件",
  "mail.welcome_seed": "种子用户欢迎邮件",
  "user.created": "新账号创建通知",
  "user.erased": "用户数据擦除清理",
  "identity.changed": "身份绑定变更提醒",
  "password.changed": "密码变更安全提醒",
  "settings.published": "站点设置生效广播",

  // 搜索与内容同步
  "search.index": "搜索索引更新",
  "search.delete": "搜索索引清理",
  "topic.published": "主题发布同步",
  "topic.updated": "主题更新同步",
  "topic.updated_append": "主题追加说明同步",
  "topic.removed": "主题移除同步",
  "topic.deleted": "主题删除同步",
  "topic.answer_accepted": "主题采纳回答同步",
  "topic.acceptance_cleared": "主题取消采纳同步",
  "topic.recommended_changed": "主题推荐回复变更",
  "topic.revision_submitted": "主题修订待审通知",
  "topic.pending_review": "主题待审通知",
  "topic.request_submitted": "楼主管理申请通知",
  "comment.published": "回复发布同步",
  "comment.withdrawn": "回复撤回同步",
  "comment.deleted": "回复删除同步",
  "comment.hidden": "回复隐藏同步",
  "comment.pending_review": "回复待审通知",
  "content.changed": "内容变更索引同步",
  "content.removed": "内容移除索引清理",

  // 成长、签到与打赏
  "content.matured": "主题经验成熟结算",
  "answer.matured": "采纳经验成熟结算",
  "vote.matured": "点赞经验成熟结算",
  "reward.reversed": "成长奖励冲正通知",
  "task.completed": "任务完成奖励通知",
  "level.changed": "等级变更通知",
  "growth.published": "成长规则生效广播",
  "growth.rules.published": "成长规则发布广播",
  "award.tipped": "内容打赏通知",
  "checkin.recorded": "每日签到里程碑核验",

  // 抽奖与奖品履约
  "giveaway.topic_permission_requested": "抽奖主题授权申请",
  "giveaway.topic_permission_responded": "抽奖主题授权答复",
  "giveaway.submitted": "抽奖活动提交审核",
  "giveaway.approve": "抽奖审核通过通知",
  "giveaway.approved": "抽奖活动已批准",
  "giveaway.return": "抽奖审核退回通知",
  "giveaway.pause": "抽奖活动暂停通知",
  "giveaway.resume": "抽奖活动恢复通知",
  "giveaway.cancel": "抽奖活动取消通知",
  "giveaway.entered": "抽奖参与记录",
  "giveaway.frozen": "抽奖名单冻结通知",
  "giveaway.cutoff": "抽奖截止快照",
  "giveaway.draw": "抽奖开奖执行",
  "giveaway.drawn": "抽奖开奖结果通知",
  "giveaway.fulfil": "奖品履约处理",
  "award.offered": "中奖资格发放通知",
  "award.expiring": "奖品即将过期提醒",
  "award.claimed": "奖品领取结算",
  "award.delivered": "奖品已交付通知",

  // 隐私与合规
  "privacy.requested": "隐私工单执行",
  "privacy.export": "数据导出打包",
  "privacy.erasure": "账号注销擦除",
  "privacy.erased": "账号擦除收尾清理",

  // 外链、治理与运维
  "link.reported": "外链举报待审通知",
  "domain.policy.changed": "外链域名策略变更",
  "case.transferred": "审核案件移交通知",
  "media.cleanup": "媒体附件清理",
  "release.finished": "系统发布完成清理",
};

function renderJobStatusLabel(state: string): string {
  switch (state) {
    case "leased":
      return "执行中";
    case "retry":
      return "待重试";
    default:
      return jobStatusLabel(state);
  }
}

function renderJobStatusTone(state: string): AdminBadgeTone {
  switch (state) {
    case "leased":
      return "link";
    case "retry":
      return "warn";
    default:
      return jobStatusTone(state);
  }
}

interface JobRow {
  id: string;
  eventKey?: string;
  kind?: string;
  type?: string;
  state: string;
  attempts?: number;
  lastError?: string | null;
  nextAt?: string | null;
  createdAt?: string | null;
}

export function JobsView({ actorRole = "admin" }: { actorRole?: AdminRole }) {
  const canReplay = hasAdminRole(actorRole, "owner");
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const status = searchParams.get("status") ?? "";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);

  const [data, setData] = React.useState<{ items: JobRow[]; total: number }>({ items: [], total: 0 });
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [retryId, setRetryId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [dialogError, setDialogError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ page: String(page) });
    if (status) sp.set("status", status);
    const res = await apiRequest<unknown>(`/api/admin/jobs?${sp.toString()}`, { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    const parsed = extractArray<JobRow>(res.data);
    setData({ items: parsed.items, total: parsed.total });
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

  const handleRetry = async (reason: string) => {
    if (!retryId) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiRequest(`/api/admin/jobs/${retryId}/retry`, {
      method: "POST",
      body: { reason },
      idempotencyKey: makeIdempotencyKey("jretry"),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(res.message);
      return;
    }
    toast.push({ title: "死信任务已幂等重新入队", tone: "success" });
    setRetryId(null);
    await load();
  };

  const totalPages = Math.max(1, Math.ceil(data.total / ADMIN_PAGE_SIZE));

  return (
    <div className="space-y-4">
      <AdminPageHeader
        title={canReplay ? "后台任务队列" : "后台任务队列（只读）"}
        description="查看异步作业状态与失败摘要。仅所有者可幂等重放死信任务，严禁执行任意 SQL 或命令。"
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} loading={loading}>
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        }
      />

      <div className="of-panel flex flex-wrap items-end gap-3 p-4">
        <div className="w-48">
          <Field id="jobs-status" label="任务状态">
            {(props) => (
              <Select
                {...props}
                value={status}
                onChange={(e) => {
                  const next = e.target.value;
                  router.replace(next ? `/admin/jobs?status=${next}` : "/admin/jobs");
                }}
              >
                <option value="">全部</option>
                <option value="pending">待执行</option>
                <option value="leased">执行中</option>
                <option value="done">已完成</option>
                <option value="retry">待重试</option>
                <option value="dead">死信</option>
              </Select>
            )}
          </Field>
        </div>
      </div>

      <section className="of-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2.5 text-[13px] text-[var(--muted)]">
          <span className="of-num">共 {data.total} 条任务</span>
          <DualPagination
            variant="top"
            page={page}
            totalPages={totalPages}
            basePath="/admin/jobs"
            query={{ status }}
          />
        </div>

        {error ? (
          <ErrorState
            title="加载任务队列失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void load()}>重试</Button>}
          />
        ) : loading && data.items.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载任务队列…</div>
        ) : data.items.length === 0 ? (
          <EmptyState title="暂无任务记录" description="当前筛选条件下没有后台作业。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>ID</TableHead>
                <TableHead>类型</TableHead>
                <TableHead>状态</TableHead>
                <TableHead numeric>尝试</TableHead>
                <TableHead>最近错误摘要</TableHead>
                <TableHead>创建时间</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {data.items.map((row) => {
                const rawKind = row.kind ?? row.type;
                const kindLabel = rawKind ? JOB_KIND_LABELS[rawKind] : undefined;
                return (
                <TableRow key={row.id}>
                  <TableCell className="of-num whitespace-nowrap font-mono">#{row.id}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {kindLabel ? (
                      <>
                        <div className="text-[13px] text-[var(--text)]">{kindLabel}</div>
                        <div className="font-mono text-[11px] text-[var(--muted)]">{rawKind}</div>
                      </>
                    ) : (
                      <span className="font-mono text-[13px]">{rawKind ?? "—"}</span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <Badge tone={renderJobStatusTone(row.state)}>
                      {renderJobStatusLabel(row.state)}
                    </Badge>
                  </TableCell>
                  <TableCell numeric>{row.attempts ?? 0}</TableCell>
                  <TableCell className="max-w-[260px] truncate text-[12px] text-[var(--muted)]" title={row.lastError ?? undefined}>
                    {row.lastError ?? "—"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-[12px] text-[var(--muted)]">
                    {formatShortDate(row.createdAt ?? row.nextAt)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {canReplay && (row.state === "dead" || row.state === "retry") ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setDialogError(null);
                          setRetryId(row.id);
                        }}
                      >
                        重放
                      </Button>
                    ) : (
                      <span className="text-[12px] text-[var(--muted)]">—</span>
                    )}
                  </TableCell>
                </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}

        {data.total > 0 ? (
          <DualPagination
            variant="bottom"
            page={page}
            totalPages={totalPages}
            basePath="/admin/jobs"
            query={{ status }}
          />
        ) : null}
      </section>

      <ReasonConfirmDialog
        open={Boolean(retryId)}
        onOpenChange={(open) => {
          if (!open) setRetryId(null);
        }}
        title={`重放任务 #${retryId ?? ""}`}
        targetSummary={`后台任务 #${retryId ?? ""}`}
        impactCount={1}
        reversibleNote="任务将按幂等键重新入队，请确认外部依赖已恢复"
        destructive={false}
        loading={busy}
        error={dialogError}
        onConfirm={handleRetry}
      />
    </div>
  );
}
