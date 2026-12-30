"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Eye, FileDown, RefreshCw } from "lucide-react";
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
  Textarea,
  useToast,
} from "@/ui/primitives";
import { settingsStateLabel, settingsStateTone } from "@/ui/admin/format";
import { SafeLegalMarkdown } from "./LegalDocumentView";

interface LegalDocRow {
  id: string;
  slug: string;
  locale: "zh-CN" | "en";
  revision: number;
  title: string;
  bodyMd: string;
  checksum: string;
  status: "draft" | "published" | "archived";
  mandatory: boolean;
  effectiveAt: string | null;
}

interface TemplatePreviewResponse {
  slug: string;
  locale: "zh-CN" | "en";
  title: string;
  filledBodyMd: string;
  autoFilledKeys: string[];
  remainingPlaceholders: string[];
}

const SLUGS = ["terms", "privacy", "guidelines", "cookies", "disclaimer", "dmca", "about"] as const;

const LEGAL_SLUG_LABELS: Record<(typeof SLUGS)[number], string> = {
  terms: "用户协议",
  privacy: "隐私政策",
  guidelines: "社区准则",
  cookies: "Cookie 政策",
  disclaimer: "免责声明",
  dmca: "版权投诉",
  about: "关于本站",
};

const LOCALE_LABELS: Record<string, string> = {
  "zh-CN": "简体中文",
  en: "English",
};

const ANY_PLACEHOLDER_RE = /\{\{\s*([^{}\r\n]+?)\s*\}\}/g;

function inspectDraftClient(bodyMd: string): {
  unresolved: string[];
  hasHeading: boolean;
  bodyTooShort: boolean;
  publishReady: boolean;
} {
  const unresolvedSet = new Set<string>();
  for (const match of bodyMd.matchAll(ANY_PLACEHOLDER_RE)) {
    const key = match[1]?.trim();
    if (key) unresolvedSet.add(key);
  }
  const unresolved = [...unresolvedSet].sort();
  const lines = bodyMd.split(/\r?\n/);
  const headingLine = lines.find((l) => /^#\s+\S/.test(l.trim()));
  const headingText = headingLine ? headingLine.trim().replace(/^#\s+/, "").trim() : "";
  const hasHeading = Boolean(headingLine && headingText.length >= 2);
  const bodyWithoutHeading = lines
    .filter((l) => l !== headingLine)
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
  const bodyTooShort = bodyMd.trim().length < 20 || bodyWithoutHeading.length < 6;
  return {
    unresolved,
    hasHeading,
    bodyTooShort,
    publishReady: unresolved.length === 0 && hasHeading && !bodyTooShort,
  };
}

export function AdminLegalClient() {
  const toast = useToast();
  const [docs, setDocs] = React.useState<LegalDocRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; requestId?: string } | null>(null);
  const [slug, setSlug] = React.useState<(typeof SLUGS)[number]>("terms");
  const [locale, setLocale] = React.useState<"zh-CN" | "en">("zh-CN");
  const [body, setBody] = React.useState("");
  const [mandatory, setMandatory] = React.useState(true);
  const [reason, setReason] = React.useState("发布法律条款更新");
  const [message, setMessage] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [loadingTemplate, setLoadingTemplate] = React.useState(false);
  const [autoFilledHint, setAutoFilledHint] = React.useState<string[] | null>(null);
  const [showEditorPreview, setShowEditorPreview] = React.useState(true);
  const [previewingDoc, setPreviewingDoc] = React.useState<LegalDocRow | null>(null);

  const editorCheck = React.useMemo(() => inspectDraftClient(body), [body]);

  const loadDocs = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await apiRequest<{ items: LegalDocRow[] }>("/api/admin/legal", { method: "GET" });
    setLoading(false);
    if (!res.ok) {
      setError({ message: res.message, requestId: res.requestId });
      return;
    }
    setDocs(Array.isArray(res.data.items) ? res.data.items : []);
  }, []);

  React.useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) void loadDocs();
    });
    return () => {
      active = false;
    };
  }, [loadDocs]);

  async function loadChineseTemplate() {
    setLoadingTemplate(true);
    setMessage(null);
    setAutoFilledHint(null);
    const res = await apiRequest<TemplatePreviewResponse>(
      `/api/admin/legal?mode=template&slug=${encodeURIComponent(slug)}&locale=zh-CN`,
      { method: "GET" },
    );
    setLoadingTemplate(false);
    if (!res.ok) {
      setMessage({ ok: false, text: res.message || "加载中文模板失败" });
      return;
    }
    setLocale("zh-CN");
    setBody(res.data.filledBodyMd);
    setAutoFilledHint(res.data.autoFilledKeys);
    setShowEditorPreview(true);
    const remainingCount = res.data.remainingPlaceholders.length;
    setMessage({
      ok: true,
      text:
        remainingCount > 0
          ? `已加载「${LEGAL_SLUG_LABELS[slug]}」中文模板并自动填充站点名与域名；仍有 ${remainingCount} 处运营主体占位符需按实际情况人工补填后方可发布。`
          : `已加载「${LEGAL_SLUG_LABELS[slug]}」中文模板并完成自动填充，请核对内容无误后保存并发布。`,
    });
  }

  async function createDraft(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const res = await apiRequest("/api/admin/legal", {
      method: "POST",
      body: { slug, locale, body },
      idempotencyKey: makeIdempotencyKey("legal"),
    });
    setBusy(false);
    if (res.ok) {
      setBody("");
      setAutoFilledHint(null);
      const text = "已创建草稿，请先预览并核对无未替换占位符后再不可变发布。";
      setMessage({ ok: true, text });
      toast.push({ title: text, tone: "success" });
      await loadDocs();
    } else {
      setMessage({ ok: false, text: res.message || "创建草稿失败" });
    }
  }

  async function publishDraft(doc: LegalDocRow) {
    const check = inspectDraftClient(doc.bodyMd);
    if (!check.publishReady) {
      const detail =
        check.unresolved.length > 0
          ? `包含未替换占位符：${check.unresolved.map((k) => `{{${k}}}`).join("、")}`
          : !check.hasHeading
            ? "缺少有效的一级标题（# 标题）"
            : "正文内容过短";
      setMessage({ ok: false, text: `该草稿未通过发布前校验（${detail}），请先修正并新建草稿。` });
      return;
    }

    setBusy(true);
    setMessage(null);
    const res = await apiRequest(`/api/admin/legal/${encodeURIComponent(doc.id)}/publish`, {
      method: "POST",
      body: {
        effectiveAt: new Date().toISOString(),
        mandatory,
        reason: reason.trim() || "发布法律文档版本",
      },
      idempotencyKey: makeIdempotencyKey("legalpub"),
    });
    setBusy(false);
    if (res.ok) {
      const text = "已发布新版本（旧版本已归档，不可覆盖）。";
      setMessage({ ok: true, text });
      toast.push({ title: text, tone: "success" });
      setPreviewingDoc(null);
      await loadDocs();
    } else {
      setMessage({ ok: false, text: res.message || "发布失败（需近期二次认证）" });
    }
  }

  return (
    <div className="space-y-5">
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

      <form onSubmit={(e) => void createDraft(e)} className="of-panel space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">新建法律文档草稿</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={loadingTemplate}
              onClick={() => void loadChineseTemplate()}
            >
              <FileDown className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>加载中文模板（自动填充站点名与域名）</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowEditorPreview((v) => !v)}
            >
              <Eye className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>{showEditorPreview ? "隐藏发布前预览" : "显示发布前预览"}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void loadDocs()}
              loading={loading}
            >
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
              <span>刷新版本</span>
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-[520px]">
          <Field id="legal-slug" label="文档类型">
            {(props) => (
              <Select
                {...props}
                value={slug}
                onChange={(e) => setSlug(e.target.value as (typeof SLUGS)[number])}
              >
                {SLUGS.map((s) => (
                  <option key={s} value={s}>
                    {LEGAL_SLUG_LABELS[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field id="legal-locale" label="语言版本" hint="公开前台默认展示简体中文正式版本">
            {(props) => (
              <Select
                {...props}
                value={locale}
                onChange={(e) => setLocale(e.target.value as "zh-CN" | "en")}
              >
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
              </Select>
            )}
          </Field>
        </div>

        {autoFilledHint && autoFilledHint.length > 0 ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--soft)] px-3 py-2 text-[12px] text-[var(--muted)]">
            已按站点设置自动填充字段：{autoFilledHint.map((k) => `{{${k}}}`).join("、")}。运营主体、地址与法律争议管辖等字段绝不自动虚构，请如实填写。
          </div>
        ) : null}

        <div className={showEditorPreview ? "grid grid-cols-1 gap-4 lg:grid-cols-2" : ""}>
          <div className="space-y-3">
            <Field id="legal-body" label="正文内容（Markdown）" required>
              {(props) => (
                <Textarea
                  {...props}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={12}
                  required
                  placeholder="# 文档标题&#10;请输入条款正文 Markdown 内容…"
                  className="font-mono text-[13px]"
                />
              )}
            </Field>

            {/* 实时占位符与字段检查提示 */}
            {body.trim().length > 0 ? (
              <div
                className={`rounded-[var(--radius-control)] border px-3.5 py-2.5 text-[12px] leading-5 ${
                  editorCheck.publishReady
                    ? "border-[var(--mod-border)] bg-[var(--mod-bg)] text-[var(--text)]"
                    : "border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-text)]"
                }`}
              >
                <div className="flex items-start gap-2">
                  {editorCheck.publishReady ? (
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-[var(--good)]"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  )}
                  <div className="space-y-1">
                    {editorCheck.publishReady ? (
                      <p className="m-0 font-medium">
                        实时发布校验通过：无未替换占位符，标题与正文长度符合要求。
                      </p>
                    ) : (
                      <>
                        <p className="m-0 font-medium">实时发布前检查（以下项需在发布前补齐）：</p>
                        <ul className="m-0 list-disc space-y-0.5 pl-4">
                          {editorCheck.unresolved.length > 0 ? (
                            <li>
                              存在 {editorCheck.unresolved.length} 个未替换占位符：
                              <code className="ml-1 font-mono">
                                {editorCheck.unresolved.map((k) => `{{${k}}}`).join("、")}
                              </code>
                            </li>
                          ) : null}
                          {!editorCheck.hasHeading ? (
                            <li>缺少有效的一级标题（需以 `# 标题` 开头，至少 2 个字符）</li>
                          ) : null}
                          {editorCheck.bodyTooShort ? (
                            <li>正文内容过短，请补充完整条款说明</li>
                          ) : null}
                        </ul>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {showEditorPreview ? (
            <div className="flex flex-col rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)]">
              <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--soft)] px-3.5 py-2 text-[12px] font-medium text-[var(--muted)]">
                <span>发布前真实渲染预览（与公开页面渲染一致）</span>
                <span className="font-mono">{LEGAL_SLUG_LABELS[slug]}</span>
              </div>
              <div className="max-h-[420px] overflow-y-auto p-4">
                {body.trim().length > 0 ? (
                  <SafeLegalMarkdown bodyMd={body} />
                ) : (
                  <p className="m-0 text-[13px] text-[var(--muted)]">
                    在左侧输入内容或点击上方「加载中文模板」后，这里会实时展示前台公开渲染效果。
                  </p>
                )}
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-[var(--text)]">
            <input
              type="checkbox"
              checked={mandatory}
              onChange={(e) => setMandatory(e.target.checked)}
              className="h-4 w-4"
            />
            <span>重大变更（强制下次写入前重新确认）</span>
          </label>
          <div className="min-w-[200px] flex-1 sm:max-w-[320px]">
            <Input
              aria-label="发布原因"
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="发布原因（用于审计留痕）"
            />
          </div>
          <Button type="submit" variant="primary" loading={busy} disabled={body.trim().length < 10}>
            保存草稿
          </Button>
        </div>
      </form>

      {previewingDoc ? (
        <section className="of-panel space-y-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="m-0 text-[15px] font-semibold text-[var(--text)]">
                草稿发布前预览：{LEGAL_SLUG_LABELS[previewingDoc.slug as (typeof SLUGS)[number]] ?? previewingDoc.slug}（r{previewingDoc.revision}）
              </h3>
              <Badge tone={settingsStateTone(previewingDoc.status)}>
                {settingsStateLabel(previewingDoc.status)}
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSlug(previewingDoc.slug as (typeof SLUGS)[number]);
                  setLocale(previewingDoc.locale);
                  setBody(previewingDoc.bodyMd);
                  setShowEditorPreview(true);
                  setPreviewingDoc(null);
                }}
              >
                载入到编辑器修改
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPreviewingDoc(null)}
              >
                关闭预览
              </Button>
            </div>
          </div>
          {(() => {
            const check = inspectDraftClient(previewingDoc.bodyMd);
            return !check.publishReady ? (
              <div className="rounded-[var(--radius-control)] border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[12px] text-[var(--warn-text)]">
                不可直接发布：
                {check.unresolved.length > 0
                  ? `含未替换占位符 ${check.unresolved.map((k) => `{{${k}}}`).join("、")}`
                  : !check.hasHeading
                    ? "缺少有效一级标题"
                    : "正文过短"}
              </div>
            ) : null;
          })()}
          <div className="max-h-[420px] overflow-y-auto rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-4">
            <SafeLegalMarkdown bodyMd={previewingDoc.bodyMd} />
          </div>
        </section>
      ) : null}

      <section className="of-panel overflow-hidden">
        {error ? (
          <ErrorState
            title="加载法律文档版本失败"
            reason={error.message}
            requestId={error.requestId}
            action={<Button variant="secondary" onClick={() => void loadDocs()}>重试</Button>}
          />
        ) : loading && docs.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-[var(--muted)]">正在加载版本记录…</div>
        ) : docs.length === 0 ? (
          <EmptyState title="暂无数据库版本记录" description="请先在上方加载模板或创建法律文档草稿后再发布。" />
        ) : (
          <Table>
            <TableHeader>
              <tr>
                <TableHead>文档</TableHead>
                <TableHead>语言</TableHead>
                <TableHead numeric>修订</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>发布校验</TableHead>
                <TableHead>强制重签</TableHead>
                <TableHead>操作</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {docs.map((d) => {
                const check = inspectDraftClient(d.bodyMd);
                return (
                  <TableRow key={d.id}>
                    <TableCell className="whitespace-nowrap">
                      <div className="font-medium text-[var(--text)]">
                        {LEGAL_SLUG_LABELS[d.slug as (typeof SLUGS)[number]] ?? d.slug}
                      </div>
                      <div className="font-mono text-[11px] text-[var(--muted)]">{d.slug}</div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{LOCALE_LABELS[d.locale] ?? d.locale}</TableCell>
                    <TableCell numeric className="font-mono">r{d.revision}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge tone={settingsStateTone(d.status)}>{settingsStateLabel(d.status)}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {check.publishReady ? (
                        <Badge tone="accent">就绪</Badge>
                      ) : (
                        <Badge tone="warn">
                          {check.unresolved.length > 0
                            ? `缺 ${check.unresolved.length} 项变量`
                            : "待完善"}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {d.mandatory ? <Badge tone="warn">是</Badge> : <span className="text-[var(--muted)]">否</span>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => setPreviewingDoc(d)}
                        >
                          预览
                        </Button>
                        {d.status === "draft" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            disabled={busy || !check.publishReady}
                            title={
                              !check.publishReady
                                ? "该草稿存在未替换占位符或内容不完整，暂不可发布"
                                : undefined
                            }
                            onClick={() => void publishDraft(d)}
                          >
                            发布
                          </Button>
                        ) : (
                          <a
                            href={
                              d.slug === "about"
                                ? `/about?revision=${d.revision}`
                                : `/legal/${d.slug}?revision=${d.revision}`
                            }
                            className="text-[13px] text-[var(--link)] hover:underline"
                          >
                            查看公开页
                          </a>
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
    </div>
  );
}
