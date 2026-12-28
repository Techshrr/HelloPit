"use client";

import * as React from "react";
import { Badge, Button } from "@/ui/primitives";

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

export function AdminLinksClient() {
  const [tab, setTab] = React.useState<TabKey>("rules");
  const [csrf, setCsrf] = React.useState("");
  const [rules, setRules] = React.useState<RuleRow[]>([]);
  const [policyRevision, setPolicyRevision] = React.useState(0);
  const [legacyDomains, setLegacyDomains] = React.useState<string[]>([]);
  const [reports, setReports] = React.useState<ReportRow[]>([]);
  const [stats, setStats] = React.useState<StatRow[]>([]);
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
    const res = await fetch("/api/admin/links", { cache: "no-store" });
    const json = (await res.json()) as {
      ok?: boolean;
      data?: {
        items: RuleRow[];
        policyRevision: number;
        legacyBlockedDomains: string[];
      };
    };
    if (res.ok && json.ok && json.data) {
      setRules(json.data.items);
      setPolicyRevision(json.data.policyRevision);
      setLegacyDomains(json.data.legacyBlockedDomains);
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    fetch("/api/auth/context", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json() as Promise<{ ok?: boolean; data?: { csrf?: string } }>)
      .then((json) => {
        if (active && json.ok && json.data?.csrf) setCsrf(json.data.csrf);
      })
      .catch(() => undefined);
    fetch("/api/admin/links", { cache: "no-store" })
      .then(
        (r) =>
          r.json() as Promise<{
            ok?: boolean;
            data?: {
              items: RuleRow[];
              policyRevision: number;
              legacyBlockedDomains: string[];
            };
          }>,
      )
      .then((json) => {
        if (active && json.ok && json.data) {
          setRules(json.data.items);
          setPolicyRevision(json.data.policyRevision);
          setLegacyDomains(json.data.legacyBlockedDomains);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    let active = true;
    if (tab === "reports") {
      fetch("/api/admin/links/reports", { cache: "no-store" })
        .then((r) => r.json() as Promise<{ ok?: boolean; data?: { items: ReportRow[] } }>)
        .then((json) => {
          if (active && json.ok && json.data) setReports(json.data.items);
        })
        .catch(() => undefined);
    }
    if (tab === "stats") {
      fetch("/api/admin/links/stats", { cache: "no-store" })
        .then((r) => r.json() as Promise<{ ok?: boolean; data?: { items: StatRow[] } }>)
        .then((json) => {
          if (active && json.ok && json.data) setStats(json.data.items);
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [tab]);

  async function submitRule(dryRun: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/links${dryRun ? "?dryRun=1" : ""}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
          "If-Match": `"${policyRevision}"`,
        },
        body: JSON.stringify({
          host: host.trim(),
          includeSubdomains,
          action,
          reason: reason.trim() || "后台外链策略更新",
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { affectedLinks: number; policyRevision: number };
        error?: { message?: string };
      };
      if (res.ok && json.ok && json.data) {
        setImpactCount(json.data.affectedLinks);
        if (!dryRun) {
          setHost("");
          setReason("");
          setMessage({
            ok: true,
            text: `已发布规则修订 r${json.data.policyRevision}（影响活跃引用 ${json.data.affectedLinks} 条）。`,
          });
          await loadRules();
        } else {
          setMessage({ ok: true, text: `预检完成：当前将影响活跃引用 ${json.data.affectedLinks} 条。` });
        }
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "保存规则失败（请确认近期二次认证）" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleInspect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/outbound/inspect", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({ url: inspectUrl }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: typeof verdict;
        error?: { message?: string };
      };
      if (res.ok && json.ok && json.data) {
        setVerdict(json.data);
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "模拟判定失败" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function loadHistory(id: string) {
    const res = await fetch(`/api/admin/links/${encodeURIComponent(id)}`, { cache: "no-store" });
    const json = (await res.json()) as { ok?: boolean; data?: { items: RuleRow[] } };
    if (res.ok && json.ok && json.data) {
      setHistoryRuleId(id);
      setHistoryItems(json.data.items);
    }
  }

  async function handleRevert(id: string, rev: number) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/links/${encodeURIComponent(id)}/revert`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
        },
        body: JSON.stringify({ revision: rev, reason: `回退至历史版本 r${rev}` }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { policyRevision: number };
        error?: { message?: string };
      };
      if (res.ok && json.ok && json.data) {
        setMessage({ ok: true, text: `已生成回退新版本 r${json.data.policyRevision}。` });
        setHistoryItems(null);
        await loadRules();
      } else {
        setMessage({ ok: false, text: json.error?.message ?? "回退失败" });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2 border-b border-[var(--border)] pb-3">
        {(
          [
            ["rules", "域名规则"],
            ["inspect", "模拟判定"],
            ["reports", "外链举报"],
            ["stats", "去标识趋势"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-[var(--radius-control)] px-3.5 py-2 text-[13px] font-medium ${
              tab === key
                ? "bg-[var(--accent)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {message ? (
        <div
          role="status"
          className={`rounded-[var(--radius-control)] border px-4 py-2.5 text-[13px] ${
            message.ok
              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]"
              : "border-[var(--danger)] text-[var(--danger)]"
          }`}
        >
          {message.text}
        </div>
      ) : null}

      {tab === "rules" ? (
        <div className="space-y-5">
          <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5">
            <h2 className="m-0 mb-3 text-[15px] font-semibold text-[var(--text)]">
              新增规则（当前策略版本 r{policyRevision}）
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="纯主机名，例如 blocked.example.org"
                className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]"
              />
              <select
                value={action}
                onChange={(e) => setAction(e.target.value as typeof action)}
                className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]"
              >
                <option value="deny">阻断（deny）</option>
                <option value="warn">警示（warn）</option>
                <option value="confirm">标准确认（confirm，仍需确认）</option>
              </select>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="变更原因（审计留痕，必填）"
                className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]"
              />
              <label className="flex items-center gap-2 text-[13px] text-[var(--text)]">
                <input
                  type="checkbox"
                  checked={includeSubdomains}
                  onChange={(e) => setIncludeSubdomains(e.target.checked)}
                />
                <span>包含子域名（标签边界匹配）</span>
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={busy || !host.trim()} onClick={() => void submitRule(true)}>
                预览影响数
              </Button>
              <Button disabled={busy || !host.trim() || !reason.trim()} onClick={() => void submitRule(false)}>
                原子发布新修订
              </Button>
              {impactCount !== null ? (
                <span className="text-[12px] text-[var(--muted)]">预计影响活跃外链：{impactCount} 条</span>
              ) : null}
            </div>
          </div>

          {legacyDomains.length > 0 ? (
            <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 text-[13px]">
              <strong>历史 seo.blockedDomains（只读）：</strong>
              <span className="ml-2 font-mono">{legacyDomains.join(", ")}</span>
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead className="border-b border-[var(--border)] text-[var(--muted)]">
                <tr>
                  <th className="px-4 py-2.5">主机名</th>
                  <th className="px-4 py-2.5">范围</th>
                  <th className="px-4 py-2.5">处置</th>
                  <th className="px-4 py-2.5">修订</th>
                  <th className="px-4 py-2.5">原因</th>
                  <th className="px-4 py-2.5">操作</th>
                </tr>
              </thead>
              <tbody>
                {rules.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted)]">
                      暂无已发布规则
                    </td>
                  </tr>
                ) : (
                  rules.map((r) => (
                    <tr key={r.id} className="border-b border-[var(--border)] last:border-b-0">
                      <td className="px-4 py-2.5 font-mono">{r.hostAscii}</td>
                      <td className="px-4 py-2.5">{r.includeSubdomains ? "含子域" : "精确"}</td>
                      <td className="px-4 py-2.5">
                        <Badge tone={r.action === "deny" ? "danger" : r.action === "warn" ? "accent" : "neutral"}>
                          {ACTION_LABEL[r.action] ?? r.action}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 font-mono">r{r.revision}</td>
                      <td className="px-4 py-2.5 text-[var(--muted)]">{r.reason}</td>
                      <td className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => void loadHistory(r.id)}
                          className="text-[12px] text-[var(--accent)] underline"
                        >
                          历史/回退
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {historyItems && historyRuleId ? (
            <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="m-0 text-[14px] font-semibold">修订历史</h3>
                <button
                  type="button"
                  onClick={() => setHistoryItems(null)}
                  className="text-[12px] text-[var(--muted)]"
                >
                  关闭
                </button>
              </div>
              <div className="space-y-1.5 text-[13px]">
                {historyItems.map((h) => (
                  <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--border)] px-3 py-2">
                    <span>
                      <code className="font-mono">r{h.revision}</code> · {ACTION_LABEL[h.action]} · {h.status} · {h.reason}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRevert(historyRuleId, h.revision)}
                      className="text-[12px] text-[var(--accent)] underline"
                    >
                      回退到此版
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "inspect" ? (
        <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5">
          <h2 className="m-0 mb-2 text-[15px] font-semibold">模拟判定（不访问网络、不留存原文）</h2>
          <form onSubmit={(e) => void handleInspect(e)} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={inspectUrl}
              onChange={(e) => setInspectUrl(e.target.value)}
              placeholder="输入测试链接（仅返回去敏主机与判定结论）"
              className="min-w-[260px] flex-1 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]"
            />
            <Button type="submit" disabled={busy || !inspectUrl.trim()}>
              模拟检测
            </Button>
          </form>
          {verdict ? (
            <div className="mt-4 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-2)] p-4 text-[13px] space-y-1">
              <div>判定结论：<strong>{verdict.decision}</strong>（策略 r{verdict.revision}）</div>
              {verdict.hostAscii ? <div>ASCII 主机：<code className="font-mono">{verdict.hostAscii}</code></div> : null}
              {verdict.hostUnicode && verdict.hostUnicode !== verdict.hostAscii ? (
                <div>Unicode 主机：<code className="font-mono">{verdict.hostUnicode}</code></div>
              ) : null}
              <div>原因：{verdict.reason}</div>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "reports" ? (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead className="border-b border-[var(--border)] text-[var(--muted)]">
              <tr>
                <th className="px-4 py-2.5">案件</th>
                <th className="px-4 py-2.5">主机名</th>
                <th className="px-4 py-2.5">状态</th>
                <th className="px-4 py-2.5">举报数</th>
                <th className="px-4 py-2.5">原因</th>
              </tr>
            </thead>
            <tbody>
              {reports.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-[var(--muted)]">暂无外链举报</td>
                </tr>
              ) : (
                reports.map((r) => (
                  <tr key={r.id} className="border-b border-[var(--border)] last:border-b-0">
                    <td className="px-4 py-2.5 font-mono">#{r.id}</td>
                    <td className="px-4 py-2.5 font-mono">{r.hostAscii}</td>
                    <td className="px-4 py-2.5">{r.status}</td>
                    <td className="px-4 py-2.5">{r.reportCount}</td>
                    <td className="px-4 py-2.5">{r.reportReasons.join(", ")}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "stats" ? (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead className="border-b border-[var(--border)] text-[var(--muted)]">
              <tr>
                <th className="px-4 py-2.5">日期</th>
                <th className="px-4 py-2.5">处置结果</th>
                <th className="px-4 py-2.5">去标识次数</th>
              </tr>
            </thead>
            <tbody>
              {stats.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-4 py-6 text-center text-[var(--muted)]">近 30 日暂无聚合数据</td>
                </tr>
              ) : (
                stats.map((s) => (
                  <tr key={`${s.day}-${s.decision}`} className="border-b border-[var(--border)] last:border-b-0">
                    <td className="px-4 py-2.5 font-mono">{s.day}</td>
                    <td className="px-4 py-2.5">{s.decision}</td>
                    <td className="px-4 py-2.5 font-mono">{s.total}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
