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

const AUDIT_RESULT_META: Record<string, { label: string; tone: "good" | "warn" | "danger" }> = {
  ok: { label: "成功", tone: "good" },
  denied: { label: "已拒绝", tone: "warn" },
  error: { label: "失败", tone: "danger" },
};

const AUDIT_ACTION_PREFIX_LABELS: Record<string, string> = {
  "user.": "用户处置",
  "role.": "角色变更",
  "moderator.": "版主任命",
  "category.": "分类管理",
  "tag.": "标签管理",
  "badge.": "徽章管理",
  "announcement.": "公告管理",
  "invite.": "邀请管理",
  "invite_review.": "邀请协查",
  "waitlist.": "候补审核",
  "comment.": "回复审核",
  "topic.": "主题审核",
  "topic_request.": "楼主申请审批",
  "report.": "举报处理",
  "settings.": "站点设置",
  "site.": "站点初始化",
  "growth.": "成长规则",
  "task.": "任务运营",
  "ranking.": "榜单设置",
  "rankings.": "榜单设置",
  "appearance.": "外观品牌",
  "giveaway.": "抽奖活动",
  "award.": "奖品履约",
  "fulfilment.": "履约清理",
  "case.": "审核案件",
  "appeal.": "申诉复核",
  "moderation.": "内容审核",
  "legal.": "法律文档",
  "link.": "外链策略",
  "outbound.": "外链策略",
  "domain_rule.": "外链域名规则",
  "privacy.": "隐私工单",
  "mail.": "邮件服务",
  "smtp.": "SMTP 配置",
  "integration.": "第三方集成",
  "auth.": "登录认证",
  "identity.": "身份绑定",
  "mfa.": "二步验证",
  "storage.": "存储检索",
  "job.": "后台任务",
  "jobs.": "后台任务",
  "release.": "系统升级",
  "upgrade.": "系统升级",
  "reconcile.": "升级对账",
};

function resolveAuditActionLabel(action: string): string | null {
  for (const [prefix, label] of Object.entries(AUDIT_ACTION_PREFIX_LABELS)) {
    if (action.startsWith(prefix)) return label;
  }
  return null;
}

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
            {(props) => <Input {...props} name="actor" defaultValue={actor} placeholder="例如 12" />}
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
                  <TableCell className="of-num whitespace-nowrap font-mono text-[13px]">
                    {row.actorId ? `#${row.actorId}` : "系统"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {resolveAuditActionLabel(row.action) ? (
                      <>
                        <div className="text-[13px] text-[var(--text)]">{resolveAuditActionLabel(row.action)}</div>
                        <div className="font-mono text-[11px] text-[var(--muted)]">{row.action}</div>
                      </>
                    ) : (
                      <span className="font-mono text-[13px]">{row.action}</span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-[13px]">{row.target}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {(() => {
                      const meta = AUDIT_RESULT_META[row.result] ?? { label: row.result, tone: "warn" as const };
                      return <Badge tone={meta.tone}>{meta.label}</Badge>;
                    })()}
                  </TableCell>
                  <TableCell className="max-w-[260px] truncate text-[13px]" title={row.reason ?? undefined}>
                    {row.reason ?? "—"}
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-[12px] text-[var(--muted)]">{row.requestId}</TableCell>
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
