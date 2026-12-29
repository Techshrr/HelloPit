"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useToast,
} from "@/ui/primitives";
import {
  caseStatusLabel,
  caseStatusTone,
  settingsStateLabel,
  settingsStateTone,
  type AdminBadgeTone,
} from "@/ui/admin/format";

interface RuleRow {
  id: string;
  hostAscii: string;
  includeSubdomains: boolean;
  action: "deny" | "warn" | "confirm";
  revision: number;
  version: number;
  status: "published" | "archived" | "disabled";
  reason: string;
  expiresAt: string | null;
}

interface ReportRow {
  id: string;
  linkId: string;
  hostAscii: string;
  status: string;
  reportCount: number;
  reportReasons: string[];
  createdAt: string;
}

interface StatRow {
  day: string;
  decision: string;
  total: number;
}

type TabKey = "rules" | "inspect" | "reports" | "stats";

const ACTION_LABEL: Record<string, string> = {
  deny: "阻断",
  warn: "警示",
  confirm: "标准确认",
};

const ACTION_TONE: Record<string, AdminBadgeTone> = {
  deny: "danger",
  warn: "warn",
  confirm: "neutral",
};

const VERDICT_LABELS: Record<string, string> = {
  allow: "放行",
  confirm: "标准确认跳转",
  warn: "风险警示",
  deny: "已阻断",
  blocked: "已阻断",
  invalid: "无效链接",
};

const RULE_STATUS_LABELS: Record<string, string> = {
  disabled: "已停用",
};

const REASON_LABELS: Record<string, string> = {
  phishing: "钓鱼风险",
  malware: "恶意链接",
  scam: "诈骗/诱导",
  spam: "广告/灌水",
  nsfw: "不当内容",
  illegal: "违法违规",
  broken: "无法访问",
  other: "其他原因",
};

function renderCaseStatus(status: string): { label: string; tone: AdminBadgeTone } {
  if (status === "resolved") return { label: "已裁决", tone: "good" };
  if (status === "dismissed") return { label: "已驳回", tone: "neutral" };
  return { label: caseStatusLabel(status), tone: caseStatusTone(status) };
}

export function AdminLinksClient() {
  const toast = useToast();
  const [tab, setTab] = React.useState<TabKey>("rules");
  const [rules, setRules] = React.useState<RuleRow[]>([]);
  const [policyRevision, setPolicyRevision] = React.useState(0);
  const [legacyDomains, setLegacyDomains] = React.useState<string[]>([]);
  const [reports, setReports] = React.useState<ReportRow[]>([]);
  const [stats, setStats] = React.useState<StatRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  // 新增规则表单
  const [host, setHost] = React.useState("");
  const [includeSubdomains, setIncludeSubdomains] = React.useState(false);
  const [action, setAction] = React.useState<"deny" | "warn" | "confirm">("deny");
  const [reason, setReason] = React.useState("");
  const [impactCount, setImpactCount] = React.useState<number | null>(null);

  // 模拟判定
  const [inspectUrl, setInspectUrl] = React.useState("");
  const [verdict, setVerdict] = React.useState<{
    decision: string;
    hostAscii?: string;
    hostUnicode?: string;
    reason: string;
    revision: number;
  } | null>(null);

  // 回退历史
  const [historyItems, setHistoryItems] = React.useState<RuleRow[] | null>(null);
  const [historyRuleId, setHistoryRuleId] = React.useState<string | null>(null);

  const loadRules = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{
      items: RuleRow[];
      policyRevision: number;
      legacyBlockedDomains: string[];
    }>("/api/admin/links", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setRules(Array.isArray(res.data.items) ? res.data.items : []);
    setPolicyRevision(res.data.policyRevision);
    setLegacyDomains(Array.isArray(res.data.legacyBlockedDomains) ? res.data.legacyBlockedDomains : []);
  }, []);

  const loadReports = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{ items: ReportRow[] }>("/api/admin/links/reports", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setReports(Array.isArray(res.data.items) ? res.data.items : []);
  }, []);

  const loadStats = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{ items: StatRow[] }>("/api/admin/links/stats", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setStats(Array.isArray(res.data.items) ? res.data.items : []);
  }, []);

  React.useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      if (tab === "rules") void loadRules();
      else if (tab === "reports") void loadReports();
      else if (tab === "stats") void loadStats();
      else setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [loadReports, loadRules, loadStats, tab]);

  async function submitRule(dryRun: boolean) {
    setBusy(true);
    setMessage(null);
    const res = await apiRequest<{ affectedLinks: number; policyRevision: number }>(
      `/api/admin/links${dryRun ? "?dryRun=1" : ""}`,
      {
        method: "POST",
        body: {
          host: host.trim(),
          includeSubdomains,
          action,
          reason: reason.trim() || "后台外链策略更新",
        },
        ifMatchVersion: policyRevision,
        idempotencyKey: makeIdempotencyKey("linkrule"),
      },
    );
    setBusy(false);
    if (res.ok) {
      setImpactCount(res.data.affectedLinks);
      if (!dryRun) {
        setHost("");
        setReason("");
        const text = `已发布规则修订 r${res.data.policyRevision}（影响活跃引用 ${res.data.affectedLinks} 条）。`;
        setMessage({ ok: true, text });
        toast.push({ title: text, tone: "success" });
        await loadRules();
      } else {
        setMessage({ ok: true, text: `预检完成：当前将影响活跃引用 ${res.data.affectedLinks} 条。` });
      }
    } else {
      setMessage({ ok: false, text: res.message || "保存规则失败（请确认近期二次认证）" });
    }
  }

  async function handleInspect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const res = await apiRequest<NonNullable<typeof verdict>>("/api/admin/outbound/inspect", {
      method: "POST",
      body: { url: inspectUrl },
      idempotencyKey: makeIdempotencyKey("linkinsp"),
    });
    setBusy(false);
    if (res.ok) {
      setVerdict(res.data);
    } else {
      setMessage({ ok: false, text: res.message || "模拟判定失败" });
    }
  }

  async function loadHistory(id: string) {
    const res = await apiRequest<{ items: RuleRow[] }>(`/api/admin/links/${encodeURIComponent(id)}`, {
      method: "GET",
    });
    if (res.ok) {
      setHistoryRuleId(id);
      setHistoryItems(Array.isArray(res.data.items) ? res.data.items : []);
    } else {
      setMessage({ ok: false, text: res.message || "加载修订历史失败" });
    }
  }

  async function handleRevert(id: string, rev: number) {
    setBusy(true);
    setMessage(null);
    const res = await apiRequest<{ policyRevision: number }>(
      `/api/admin/links/${encodeURIComponent(id)}/revert`,
      {
        method: "POST",
        body: { revision: rev, reason: `回退至历史版本 r${rev}` },
        ifMatchVersion: policyRevision,
        idempotencyKey: makeIdempotencyKey("linkrev"),
      },
    );
    setBusy(false);
    if (res.ok) {
      const text = `已生成回退新版本 r${res.data.policyRevision}。`;
      setMessage({ ok: true, text });
      toast.push({ title: text, tone: "success" });
      setHistoryItems(null);
      await loadRules();
    } else {
      setMessage({ ok: false, text: res.message || "回退失败" });
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="外链管理视图切换">
          {(
            [
              ["rules", "域名规则"],
              ["inspect", "模拟判定"],
              ["reports", "外链举报"],
              ["stats", "去标识趋势"],
            ] as const
          ).map(([key, label]) => (
            <Button
              key={key}
              role="tab"
              aria-selected={tab === key}
              variant={tab === key ? "primary" : "secondary"}
              size="sm"
              onClick={() => setTab(key)}
            >
              {label}
            </Button>
          ))}
        </div>
        {tab !== "inspect" ? (
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            onClick={() => {
              if (tab === "rules") void loadRules();
              else if (tab === "reports") void loadReports();
              else void loadStats();
            }}
          >
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
            <span>刷新</span>
          </Button>
        ) : null}
      </div>

      {message ? (
        <div
          role="status"
          className={`rounded-[var(--radius-control)] border px-4 py-2.5 text-[13px] ${
            message.ok
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]"
              : "border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      {tab === "rules" ? (
        <div className="space-y-5">
          <div className="of-panel space-y-4 p-5">
            <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">
              新增域名规则（当前策略版本 r{policyRevision}）
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="link-host" label="主机名" required>
                {(props) => (
                  <Input
                    {...props}
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="纯主机名，例如 blocked.example.org"
                  />
                )}
              </Field>
              <Field id="link-action" label="处置策略" required>
                {(props) => (
                  <Select
                    {...props}
                    value={action}
                    onChange={(e) => setAction(e.target.value as typeof action)}
                  >
                    <option value="deny">阻断</option>
                    <option value="warn">警示</option>
                    <option value="confirm">标准确认（仍需人工确认）</option>
                  </Select>
                )}
              </Field>
              <Field id="link-reason" label="变更原因（审计留痕）" required>
                {(props) => (
                  <Input
                    {...props}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="请填写规则变更原因"
                  />
                )}
              </Field>
              <div className="flex items-end pb-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={includeSubdomains}
                    onChange={(e) => setIncludeSubdomains(e.target.checked)}
                    className="h-4 w-4"
                  />
                  <span>包含子域名（按域名标签边界匹配）</span>
                </label>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={busy || !host.trim()} onClick={() => void submitRule(true)}>
                预览影响数
              </Button>
              <Button variant="primary" loading={busy} disabled={!host.trim() || !reason.trim()} onClick={() => void submitRule(false)}>
                原子发布新修订
              </Button>
              {impactCount !== null ? (
                <span className="of-num text-[12px] text-[var(--muted)]">预计影响活跃外链：{impactCount} 条</span>
              ) : null}
            </div>
          </div>

          {legacyDomains.length > 0 ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-4 py-3 text-[13px] text-[var(--text)]">
              <strong className="font-medium">历史禁用域名（只读）：</strong>
              <span className="ml-2 font-mono">{legacyDomains.join("、")}</span>
            </div>
          ) : null}

          <section className="of-panel overflow-hidden">
            {error ? (
              <ErrorState
                title="加载域名规则失败"
                reason={error.message}
                requestId={error.requestId}
                action={<Button variant="secondary" onClick={() => void loadRules()}>重试</Button>}
              />
            ) : loading && rules.length === 0 ? (
              <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载域名规则…</div>
            ) : rules.length === 0 ? (
              <EmptyState title="暂无已发布规则" description="在上方填写主机名与原因即可创建并发布规则。" />
            ) : (
              <Table>
                <TableHeader>
                  <tr>
                    <TableHead>主机名</TableHead>
                    <TableHead>范围</TableHead>
                    <TableHead>处置</TableHead>
                    <TableHead numeric>修订</TableHead>
                    <TableHead>原因</TableHead>
                    <TableHead>操作</TableHead>
                  </tr>
                </TableHeader>
                <TableBody>
                  {rules.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell className="whitespace-nowrap font-mono">{r.hostAscii}</TableCell>
                      <TableCell className="whitespace-nowrap">{r.includeSubdomains ? "含子域" : "精确"}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge tone={ACTION_TONE[r.action] ?? "neutral"}>
                          {ACTION_LABEL[r.action] ?? r.action}
                        </Badge>
                      </TableCell>
                      <TableCell numeric className="font-mono">r{r.revision}</TableCell>
                      <TableCell className="max-w-[280px] truncate text-[var(--muted)]" title={r.reason}>
                        {r.reason}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Button variant="ghost" size="sm" onClick={() => void loadHistory(r.id)}>
                          历史/回退
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </section>

          {historyItems && historyRuleId ? (
            <section className="of-panel space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="m-0 text-[14px] font-semibold text-[var(--text)]">规则修订历史</h3>
                <Button variant="ghost" size="sm" onClick={() => setHistoryItems(null)}>
                  关闭
                </Button>
              </div>
              <div className="space-y-2 text-[13px]">
                {historyItems.map((h) => (
                  <div
                    key={h.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <code className="font-mono text-[12px]">r{h.revision}</code>
                      <Badge tone={ACTION_TONE[h.action] ?? "neutral"}>{ACTION_LABEL[h.action] ?? h.action}</Badge>
                      <Badge tone={settingsStateTone(h.status)}>
                        {RULE_STATUS_LABELS[h.status] ?? settingsStateLabel(h.status)}
                      </Badge>
                      <span className="text-[var(--muted)]">{h.reason}</span>
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleRevert(historyRuleId, h.revision)}
                    >
                      回退到此版
                    </Button>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {tab === "inspect" ? (
        <section className="of-panel space-y-4 p-5">
          <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">模拟判定（不访问网络、不留存原文）</h2>
          <form onSubmit={(e) => void handleInspect(e)} className="flex flex-wrap items-end gap-2.5">
            <div className="min-w-[260px] flex-1">
              <Field id="link-inspect-url" label="测试链接">
                {(props) => (
                  <Input
                    {...props}
                    value={inspectUrl}
                    onChange={(e) => setInspectUrl(e.target.value)}
                    placeholder="输入待检测链接（仅返回去敏主机与判定结论）"
                  />
                )}
              </Field>
            </div>
            <Button type="submit" variant="primary" loading={busy} disabled={!inspectUrl.trim()}>
              模拟检测
            </Button>
          </form>
          {verdict ? (
            <dl className="grid grid-cols-1 gap-2.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] p-4 text-[13px] sm:grid-cols-2">
              <div>
                <dt className="text-[12px] text-[var(--muted)]">判定结论</dt>
                <dd className="m-0 font-semibold text-[var(--text)]">
                  {VERDICT_LABELS[verdict.decision] ?? verdict.decision}（策略 r{verdict.revision}）
                </dd>
              </div>
              {verdict.hostAscii ? (
                <div>
                  <dt className="text-[12px] text-[var(--muted)]">标准化主机名（ASCII）</dt>
                  <dd className="m-0 font-mono">{verdict.hostAscii}</dd>
                </div>
              ) : null}
              {verdict.hostUnicode && verdict.hostUnicode !== verdict.hostAscii ? (
                <div>
                  <dt className="text-[12px] text-[var(--muted)]">展示主机名（Unicode）</dt>
                  <dd className="m-0 font-mono">{verdict.hostUnicode}</dd>
                </div>
              ) : null}
              <div className="sm:col-span-2">
                <dt className="text-[12px] text-[var(--muted)]">原因说明</dt>
                <dd className="m-0">{verdict.reason}</dd>
              </div>
            </dl>
          ) : null}
        </section>
      ) : null}

      {tab === "reports" ? (
        <section className="of-panel overflow-hidden">
          {error ? (
            <ErrorState
              title="加载外链举报失败"
              reason={error.message}
              requestId={error.requestId}
              action={<Button variant="secondary" onClick={() => void loadReports()}>重试</Button>}
            />
          ) : loading && reports.length === 0 ? (
            <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载外链举报…</div>
          ) : reports.length === 0 ? (
            <EmptyState title="暂无外链举报" description="当前没有待处理或历史外链举报案件。" />
          ) : (
            <Table>
              <TableHeader>
                <tr>
                  <TableHead>案件</TableHead>
                  <TableHead>主机名</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead numeric>举报数</TableHead>
                  <TableHead>原因</TableHead>
                </tr>
              </TableHeader>
              <TableBody>
                {reports.map((r) => {
                  const st = renderCaseStatus(r.status);
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="of-num whitespace-nowrap font-mono">#{r.id}</TableCell>
                      <TableCell className="whitespace-nowrap font-mono">{r.hostAscii}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </TableCell>
                      <TableCell numeric>{r.reportCount}</TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1.5">
                          {r.reportReasons.length > 0 ? (
                            r.reportReasons.map((reasonKey) => (
                              <Badge key={reasonKey} tone="neutral">
                                {REASON_LABELS[reasonKey] ?? reasonKey}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-[var(--muted)]">—</span>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </section>
      ) : null}

      {tab === "stats" ? (
        <section className="of-panel overflow-hidden">
          {error ? (
            <ErrorState
              title="加载去标识趋势失败"
              reason={error.message}
              requestId={error.requestId}
              action={<Button variant="secondary" onClick={() => void loadStats()}>重试</Button>}
            />
          ) : loading && stats.length === 0 ? (
            <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载统计数据…</div>
          ) : stats.length === 0 ? (
            <EmptyState title="近 30 日暂无聚合数据" description="外链跳转确认与拦截后将生成去标识日汇总。" />
          ) : (
            <Table>
              <TableHeader>
                <tr>
                  <TableHead>日期</TableHead>
                  <TableHead>处置结果</TableHead>
                  <TableHead numeric>去标识次数</TableHead>
                </tr>
              </TableHeader>
              <TableBody>
                {stats.map((s) => (
                  <TableRow key={`${s.day}-${s.decision}`}>
                    <TableCell className="whitespace-nowrap font-mono">{s.day}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge tone={ACTION_TONE[s.decision] ?? "neutral"}>
                        {VERDICT_LABELS[s.decision] ?? ACTION_LABEL[s.decision] ?? s.decision}
                      </Badge>
                    </TableCell>
                    <TableCell numeric className="font-mono">{s.total}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>
      ) : null}
    </div>
  );
}
