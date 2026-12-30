"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { EntryPolicy } from "@/contracts/giveaways";
import type { EntryPolicyPreviewExample } from "@/modules/giveaways/entry-policy";
import { apiRequest, makeIdempotencyKey } from "@/ui/forum/api-client";
import { Badge, Button, Field, Input, Select, Textarea } from "@/ui/primitives";

export interface GiveawayNewClientProps {
  defaultTopicId?: string;
  myTopics: ReadonlyArray<{ id: string; title: string; categoryName: string }>;
  totalMyTopics?: number;
  canCreateOfficial: boolean;
  officialOnly?: boolean;
  hostEligibility: {
    eligible: boolean;
    missing: string[];
    level: number;
    accountDays: number;
  };
}

type EntryMode = EntryPolicy["mode"];

const MODE_OPTIONS: ReadonlyArray<{ mode: EntryMode; title: string; desc: string }> = [
  { mode: "button", title: "点击报名", desc: "从活动页直接参加，评论不报名" },
  { mode: "comment", title: "任意有效评论", desc: "在指定主题发表达到最低字数的回复" },
  { mode: "phrase", title: "指定口令", desc: "整段纯文本与口令一致，含复制/填入" },
  { mode: "keyword", title: "包含关键词", desc: "自然文本命中指定关键词（任一/全部）" },
];

function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 发起抽奖页面（对应 design/preview.html #22 参加方式，docs/18, docs/22）。
 * 先选参加方式，动态展示字段与服务端 AST 3 示例规范化预览。
 */
export function GiveawayNewClient({
  defaultTopicId = "",
  myTopics,
  totalMyTopics,
  canCreateOfficial,
  officialOnly = false,
  hostEligibility,
}: GiveawayNewClientProps) {
  const router = useRouter();
  const now = React.useMemo(() => new Date(), []);
  const [official, setOfficial] = React.useState(officialOnly);
  const [mode, setMode] = React.useState<EntryMode>(defaultTopicId ? "comment" : "button");
  const [topicId, setTopicId] = React.useState(defaultTopicId);
  const [topicOptions, setTopicOptions] = React.useState<
    Array<{ id: string; title: string; categoryName: string }>
  >(() => [...myTopics]);
  const [topicSearch, setTopicSearch] = React.useState("");
  const [topicsPage, setTopicsPage] = React.useState(1);
  const [loadingMoreTopics, setLoadingMoreTopics] = React.useState(false);
  const [hasMoreTopics, setHasMoreTopics] = React.useState(
    () => (totalMyTopics ?? myTopics.length) > myTopics.length,
  );
  const [topicsLoadError, setTopicsLoadError] = React.useState<string | null>(null);

  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [rulesText, setRulesText] = React.useState(
    "每人仅限一次参与机会，免费参与。随机抽取由站方按系统安全随机源执行，结果公示遵循本页说明。如有争议可提交投诉案件复核。",
  );
  const [contact, setContact] = React.useState("站内信联系主办方");

  // 参加方式动态字段
  const [minChars, setMinChars] = React.useState(5);
  const [phrase, setPhrase] = React.useState("祝社区越来越好");
  const [keywordsText, setKeywordsText] = React.useState("开源, 分享");
  const [keywordMatch, setKeywordMatch] = React.useState<"any" | "all">("any");
  const [allowOp, setAllowOp] = React.useState(false);
  const [resultVisibility, setResultVisibility] = React.useState<"masked" | "public_floor">("masked");

  // 时间与人数
  const [startsAt, setStartsAt] = React.useState(() => toLocalInputValue(new Date(now.getTime() + 60 * 60 * 1000)));
  const [closesAt, setClosesAt] = React.useState(() => toLocalInputValue(new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)));
  const [drawAt, setDrawAt] = React.useState(() => toLocalInputValue(new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000 + 30 * 60 * 1000)));
  const [limit, setLimit] = React.useState(200);
  const [minimum, setMinimum] = React.useState(1);
  const [minLevel, setMinLevel] = React.useState(1);
  const [minAccountDays, setMinAccountDays] = React.useState(0);

  // 奖品（演示先支持单类或简单增删）
  const [prizeLabel, setPrizeLabel] = React.useState("社区荣誉徽章");
  const [prizeKind, setPrizeKind] = React.useState<"badge" | "code" | "physical">("badge");
  const [prizeQty, setPrizeQty] = React.useState(5);
  const [badgeSlug, setBadgeSlug] = React.useState("community-star");

  // 预览与提交
  const [previews, setPreviews] = React.useState<EntryPolicyPreviewExample[]>([]);
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const buildPolicyPayload = React.useCallback((): EntryPolicy => {
    if (mode === "button") {
      return { mode: "button", allowOp: official ? allowOp : false, resultVisibility };
    }
    if (mode === "comment") {
      return {
        mode: "comment",
        minChars: Number(minChars) || 5,
        allowOp: official ? allowOp : false,
        resultVisibility,
      };
    }
    if (mode === "phrase") {
      return {
        mode: "phrase",
        phrase: phrase.trim(),
        allowOp: official ? allowOp : false,
        resultVisibility,
      };
    }
    const keywords = keywordsText
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      mode: "keyword",
      keywords,
      match: keywordMatch,
      minChars: Number(minChars) || 5,
      allowOp: official ? allowOp : false,
      resultVisibility,
    };
  }, [mode, official, allowOp, resultVisibility, minChars, phrase, keywordsText, keywordMatch]);

  const handlePreview = async () => {
    setPreviewError(null);
    const res = await apiRequest<{ previews: EntryPolicyPreviewExample[] }>(
      "/api/giveaways/preview-policy",
      {
        method: "POST",
        body: { entryPolicy: buildPolicyPayload() },
      },
    );
    if (!res.ok) {
      setPreviews([]);
      setPreviewError(res.message);
      return;
    }
    setPreviews(res.data.previews);
  };

  const handleLoadMoreTopics = async () => {
    if (loadingMoreTopics) return;
    setLoadingMoreTopics(true);
    setTopicsLoadError(null);
    const nextPage = topicsPage + 1;
    const res = await apiRequest<{
      items: Array<{ id: string; title: string; categoryName: string; canEdit?: boolean }>;
      hasMore: boolean;
    }>(`/api/account/posts?status=published&page=${nextPage}`, { method: "GET" });
    setLoadingMoreTopics(false);
    if (!res.ok) {
      setTopicsLoadError(res.message);
      return;
    }
    setTopicsPage(nextPage);
    setHasMoreTopics(res.data.hasMore);
    setTopicOptions((prev) => {
      const seen = new Set(prev.map((t) => t.id));
      const merged = [...prev];
      for (const item of res.data.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push({
            id: item.id,
            title: item.title,
            categoryName: item.categoryName,
          });
        }
      }
      return merged;
    });
  };

  const filteredTopics = React.useMemo(() => {
    const kw = topicSearch.trim().toLowerCase();
    if (!kw) return topicOptions;
    return topicOptions.filter(
      (t) =>
        t.id === kw ||
        t.id.includes(kw) ||
        t.title.toLowerCase().includes(kw) ||
        t.categoryName.toLowerCase().includes(kw),
    );
  }, [topicOptions, topicSearch]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setBusy(true);
    try {
      const fields = {
        title: title.trim(),
        description: description.trim(),
        ...(topicId.trim() ? { topicId: topicId.trim() } : {}),
        startsAt: new Date(startsAt).toISOString(),
        closesAt: new Date(closesAt).toISOString(),
        drawAt: new Date(drawAt).toISOString(),
        limit: Number(limit),
        minimum: Number(minimum),
        eligibility: {
          minLevel: Number(minLevel),
          minAccountDays: Number(minAccountDays),
        },
        prizes: [
          {
            kind: prizeKind,
            label: prizeLabel.trim(),
            quantity: Number(prizeQty),
            ...(prizeKind === "badge" ? { badgeSlug: badgeSlug.trim() } : {}),
          },
        ],
        contact: contact.trim(),
        rulesText: rulesText.trim(),
        entryPolicy: buildPolicyPayload(),
      };

      const endpoint = official ? "/api/giveaways?official=1" : "/api/giveaways";
      const res = await apiRequest<{ id: string }>(endpoint, {
        method: "POST",
        body: { fields },
        idempotencyKey: makeIdempotencyKey("ga"),
      });
      if (!res.ok) {
        setSubmitError(res.message);
        return;
      }
      router.push(`/giveaways/${res.data.id}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {!official && !hostEligibility.eligible ? (
        <div
          role="alert"
          className="rounded-[8px] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-4 text-[14px] text-[var(--danger)]"
        >
          <strong>当前暂不满足普通会员发起活动条件：</strong>
          <ul className="mt-1.5 mb-0 list-disc pl-5 text-[13px]">
            {hostEligibility.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 第一步：选择参加方式 */}
      <section className="of-panel p-5">
        <h2 className="mt-0 mb-3 text-[16px] font-semibold">1. 选择参加方式</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                aria-pressed={active}
                onClick={() => setMode(opt.mode)}
                className={`of-press cursor-pointer rounded-[8px] border p-3.5 text-left ${
                  active
                    ? "border-[var(--accent)] bg-[var(--soft)]"
                    : "border-[var(--border)] bg-[var(--surface)] of-hover-surface"
                }`}
              >
                <div className="font-semibold text-[var(--text)]">{opt.title}</div>
                <div className="mt-0.5 text-[12px] text-[var(--muted)]">{opt.desc}</div>
              </button>
            );
          })}
        </div>

        <div className="mt-4 space-y-3 border-t border-[var(--border)] pt-4">
          {canCreateOfficial ? (
            <div className="space-y-1">
              <label className="flex items-center gap-2 text-[14px]">
                <input
                  type="checkbox"
                  checked={official}
                  disabled={officialOnly}
                  onChange={(e) => {
                    const next = officialOnly ? true : e.target.checked;
                    setOfficial(next);
                    if (!next && prizeKind === "physical") {
                      setPrizeKind("badge");
                    }
                  }}
                  className="h-4 w-4"
                />
                <span>以官方活动身份发起</span>
              </label>
              {officialOnly ? (
                <p className="m-0 text-[12px] text-[var(--muted)]">
                  站点当前仅开放官方抽奖活动，本表单将以官方身份创建。
                </p>
              ) : null}
            </div>
          ) : null}

          <Field
            id="ga-topic-id"
            label={mode === "button" ? "关联主题（可选）" : "关联主题（评论类必填）"}
            required={mode !== "button"}
            hint={`已加载 ${topicOptions.length}${totalMyTopics && totalMyTopics > topicOptions.length ? ` / ${totalMyTopics}` : ""} 篇可关联主题，支持按关键词或主题 ID 筛选、加载更多或直接输入主题 ID。`}
          >
            {(controlProps) => (
              <div className="space-y-2">
                {topicOptions.length > 0 ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id="ga-topic-filter"
                        type="search"
                        value={topicSearch}
                        onChange={(e) => setTopicSearch(e.target.value)}
                        placeholder="按标题关键词或主题 ID 过滤已加载主题…"
                        className="min-w-[220px] flex-1"
                      />
                      {hasMoreTopics ? (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          loading={loadingMoreTopics}
                          onClick={() => void handleLoadMoreTopics()}
                        >
                          加载更多主题
                        </Button>
                      ) : null}
                    </div>
                    <Select
                      id="ga-topic-select"
                      value={topicId}
                      onChange={(e) => setTopicId(e.target.value)}
                    >
                      <option value="">
                        {filteredTopics.length === 0
                          ? "无匹配项，可直接填写主题 ID 或加载更多"
                          : "不关联 / 从列表选择或手动填写主题 ID"}
                      </option>
                      {filteredTopics.map((t) => (
                        <option key={t.id} value={t.id}>
                          #{t.id} · {t.title}（{t.categoryName}）
                        </option>
                      ))}
                    </Select>
                    {topicsLoadError ? (
                      <p className="m-0 text-[12px] text-[var(--danger)]">{topicsLoadError}</p>
                    ) : null}
                  </div>
                ) : null}
                <Input
                  {...controlProps}
                  value={topicId}
                  onChange={(e) => setTopicId(e.target.value)}
                  placeholder="输入关联主题数字 ID，例如 42"
                />
              </div>
            )}
          </Field>

          {mode === "comment" || mode === "keyword" ? (
            <Field id="ga-min-chars" label="最少有效字素数（1–200，不计引用/代码/链接/图片/纯表情）">
              {(controlProps) => (
                <Input
                  {...controlProps}
                  type="number"
                  min={1}
                  max={200}
                  value={minChars}
                  onChange={(e) => setMinChars(Number(e.target.value))}
                />
              )}
            </Field>
          ) : null}

          {mode === "phrase" ? (
            <Field id="ga-phrase" label="指定口令（2–64 字素，单段纯文本，保留标点）" required>
              {(controlProps) => (
                <Input
                  {...controlProps}
                  value={phrase}
                  onChange={(e) => setPhrase(e.target.value)}
                  placeholder="例如：祝社区越来越好"
                />
              )}
            </Field>
          ) : null}

          {mode === "keyword" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="ga-keywords" label="关键词列表（1–5 个，逗号分隔，禁正则）" required>
                {(controlProps) => (
                  <Input
                    {...controlProps}
                    value={keywordsText}
                    onChange={(e) => setKeywordsText(e.target.value)}
                    placeholder="开源, 分享"
                  />
                )}
              </Field>
              <Field id="ga-kw-match" label="命中规则">
                {(controlProps) => (
                  <Select
                    {...controlProps}
                    value={keywordMatch}
                    onChange={(e) => setKeywordMatch(e.target.value as "any" | "all")}
                  >
                    <option value="any">任一命中（any）</option>
                    <option value="all">全部命中（all）</option>
                  </Select>
                )}
              </Field>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="ga-visibility" label="开奖结果公示范围">
              {(controlProps) => (
                <Select
                  {...controlProps}
                  value={resultVisibility}
                  onChange={(e) =>
                    setResultVisibility(e.target.value as "masked" | "public_floor")
                  }
                >
                  <option value="masked">仅脱敏昵称与票号（默认隐私保护）</option>
                  <option value="public_floor">公开中奖原楼链接与脱敏票号</option>
                </Select>
              )}
            </Field>
            {official ? (
              <label className="flex items-center gap-2 self-end pb-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={allowOp}
                  onChange={(e) => setAllowOp(e.target.checked)}
                  className="h-4 w-4"
                />
                <span>允许楼主参与（仅官方活动且楼主非主办人）</span>
              </label>
            ) : null}
          </div>

          {/* 3 示例服务端 AST 规范化预览 */}
          <div className="pt-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => void handlePreview()}>
              生成 3 示例规范化预览（服务端 AST）
            </Button>
            {previewError ? (
              <p className="mt-2 mb-0 text-[13px] text-[var(--danger)]">{previewError}</p>
            ) : null}
            {previews.length > 0 ? (
              <ul className="mt-3 mb-0 list-none space-y-2 p-0">
                {previews.map((ex, idx) => (
                  <li
                    key={idx}
                    className="rounded-[6px] border border-[var(--border)] bg-[var(--soft)] p-2.5 text-[12px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[var(--text)]">{ex.input}</span>
                      <Badge tone={ex.matched ? "good" : "danger"}>
                        {ex.matched ? "命中" : "未命中"}
                      </Badge>
                    </div>
                    <div className="mt-1 text-[var(--muted)]">
                      规范化结果：<span className="font-mono">{ex.normalized || "（空）"}</span> · {ex.reason}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      </section>

      {/* 第二步：基本信息、时间与奖品 */}
      <section className="of-panel space-y-4 p-5">
        <h2 className="mt-0 mb-1 text-[16px] font-semibold">2. 活动信息与时间</h2>
        <Field id="ga-title" label="活动标题（5–100 字）" required>
          {(controlProps) => (
            <Input
              {...controlProps}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：读书会纪念徽章免费抽奖"
            />
          )}
        </Field>
        <Field id="ga-desc" label="活动说明（10–10000 字）" required>
          {(controlProps) => (
            <Textarea
              {...controlProps}
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="介绍本次活动的背景、奖品和注意事项"
            />
          )}
        </Field>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field id="ga-start" label="开始时间" required>
            {(controlProps) => (
              <Input
                {...controlProps}
                type="datetime-local"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
              />
            )}
          </Field>
          <Field id="ga-close" label="截止时间（持续 1 小时–30 天）" required>
            {(controlProps) => (
              <Input
                {...controlProps}
                type="datetime-local"
                value={closesAt}
                onChange={(e) => setClosesAt(e.target.value)}
              />
            )}
          </Field>
          <Field id="ga-draw" label="开奖时间（截止后 24 小时内）" required>
            {(controlProps) => (
              <Input
                {...controlProps}
                type="datetime-local"
                value={drawAt}
                onChange={(e) => setDrawAt(e.target.value)}
              />
            )}
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <Field id="ga-limit" label="参与上限">
            {(controlProps) => (
              <Input {...controlProps} type="number" min={1} max={10000} value={limit} onChange={(e) => setLimit(Number(e.target.value))} />
            )}
          </Field>
          <Field id="ga-min" label="最低开奖人数">
            {(controlProps) => (
              <Input {...controlProps} type="number" min={1} max={10000} value={minimum} onChange={(e) => setMinimum(Number(e.target.value))} />
            )}
          </Field>
          <Field id="ga-min-lv" label="参与最低等级">
            {(controlProps) => (
              <Input {...controlProps} type="number" min={1} max={10} value={minLevel} onChange={(e) => setMinLevel(Number(e.target.value))} />
            )}
          </Field>
          <Field id="ga-min-days" label="最少入站天数">
            {(controlProps) => (
              <Input {...controlProps} type="number" min={0} max={3650} value={minAccountDays} onChange={(e) => setMinAccountDays(Number(e.target.value))} />
            )}
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <Field id="ga-prize-kind" label="奖品类型">
            {(controlProps) => (
              <Select
                {...controlProps}
                value={prizeKind}
                onChange={(e) => setPrizeKind(e.target.value as "badge" | "code" | "physical")}
              >
                <option value="badge">荣誉徽章</option>
                <option value="code">独立数字兑换码</option>
                {official ? (
                  <option value="physical">实物奖品（仅官方且需开启配置）</option>
                ) : null}
              </Select>
            )}
          </Field>
          <Field id="ga-prize-label" label="奖品名称" required>
            {(controlProps) => (
              <Input {...controlProps} value={prizeLabel} onChange={(e) => setPrizeLabel(e.target.value)} />
            )}
          </Field>
          <Field id="ga-prize-qty" label="数量" required>
            {(controlProps) => (
              <Input {...controlProps} type="number" min={1} max={100} value={prizeQty} onChange={(e) => setPrizeQty(Number(e.target.value))} />
            )}
          </Field>
          {prizeKind === "badge" ? (
            <Field id="ga-badge-slug" label="徽章 Slug" required>
              {(controlProps) => (
                <Input {...controlProps} value={badgeSlug} onChange={(e) => setBadgeSlug(e.target.value)} />
              )}
            </Field>
          ) : null}
        </div>

        <Field id="ga-rules" label="规则快照文本（Markdown）" required>
          {(controlProps) => (
            <Textarea {...controlProps} rows={3} value={rulesText} onChange={(e) => setRulesText(e.target.value)} />
          )}
        </Field>
        <Field id="ga-contact" label="主办方联系渠道" required>
          {(controlProps) => (
            <Input {...controlProps} value={contact} onChange={(e) => setContact(e.target.value)} />
          )}
        </Field>
      </section>

      {submitError ? (
        <p role="alert" className="m-0 text-[14px] text-[var(--danger)]">
          {submitError}
        </p>
      ) : null}

      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "创建中..." : "创建活动草稿"}
        </Button>
        <span className="text-[12px] text-[var(--muted)]">
          创建为草稿后可核对预览并提交管理员审核。
        </span>
      </div>
    </form>
  );
}
