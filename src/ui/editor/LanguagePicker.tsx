"use client";

import * as React from "react";
import { Check, Clock3, Search } from "lucide-react";
import { Dialog } from "@/ui/primitives";
import { cn } from "@/ui/utils/cn";

export interface CodeLanguageOption {
  id: string;
  label: string;
  aliases: readonly string[];
  category: "常用" | "前端" | "后端" | "配置与运维" | "数据与文档";
}

export const CODE_LANGUAGES: readonly CodeLanguageOption[] = [
  { id: "plaintext", label: "纯文本", aliases: ["text", "plain", "txt"], category: "常用" },
  { id: "typescript", label: "TypeScript", aliases: ["ts"], category: "常用" },
  { id: "javascript", label: "JavaScript", aliases: ["js", "mjs", "cjs"], category: "常用" },
  { id: "tsx", label: "TSX", aliases: ["react-ts"], category: "前端" },
  { id: "jsx", label: "JSX", aliases: ["react"], category: "前端" },
  { id: "vue", label: "Vue", aliases: ["sfc"], category: "前端" },
  { id: "html", label: "HTML", aliases: ["htm"], category: "前端" },
  { id: "css", label: "CSS", aliases: [], category: "前端" },
  { id: "json", label: "JSON", aliases: ["jsonc"], category: "常用" },
  { id: "bash", label: "Bash / Shell", aliases: ["sh", "zsh", "shell", "shellscript"], category: "常用" },
  { id: "powershell", label: "PowerShell", aliases: ["ps1", "pwsh"], category: "配置与运维" },
  { id: "sql", label: "SQL", aliases: ["postgres", "pgsql", "mysql"], category: "常用" },
  { id: "python", label: "Python", aliases: ["py"], category: "常用" },
  { id: "go", label: "Go", aliases: ["golang"], category: "后端" },
  { id: "rust", label: "Rust", aliases: ["rs"], category: "后端" },
  { id: "php", label: "PHP", aliases: [], category: "后端" },
  { id: "csharp", label: "C#", aliases: ["cs", "c#"], category: "后端" },
  { id: "java", label: "Java", aliases: [], category: "后端" },
  { id: "kotlin", label: "Kotlin", aliases: ["kt"], category: "后端" },
  { id: "swift", label: "Swift", aliases: [], category: "后端" },
  { id: "dart", label: "Dart", aliases: [], category: "后端" },
  { id: "ruby", label: "Ruby", aliases: ["rb"], category: "后端" },
  { id: "scala", label: "Scala", aliases: [], category: "后端" },
  { id: "lua", label: "Lua", aliases: [], category: "后端" },
  { id: "c", label: "C", aliases: ["h"], category: "后端" },
  { id: "cpp", label: "C++", aliases: ["cc", "cxx", "hpp"], category: "后端" },
  { id: "yaml", label: "YAML", aliases: ["yml"], category: "配置与运维" },
  { id: "toml", label: "TOML", aliases: [], category: "配置与运维" },
  { id: "ini", label: "INI", aliases: [], category: "配置与运维" },
  { id: "properties", label: "Properties", aliases: ["java-properties"], category: "配置与运维" },
  { id: "dotenv", label: "Dotenv (.env)", aliases: ["env"], category: "配置与运维" },
  { id: "dockerfile", label: "Dockerfile", aliases: ["docker"], category: "配置与运维" },
  { id: "nginx", label: "Nginx", aliases: ["nginxconf"], category: "配置与运维" },
  { id: "terraform", label: "Terraform / HCL", aliases: ["tf", "hcl"], category: "配置与运维" },
  { id: "makefile", label: "Makefile", aliases: ["make"], category: "配置与运维" },
  { id: "graphql", label: "GraphQL", aliases: ["gql"], category: "数据与文档" },
  { id: "prisma", label: "Prisma", aliases: [], category: "数据与文档" },
  { id: "proto", label: "Protobuf", aliases: ["protobuf"], category: "数据与文档" },
  { id: "xml", label: "XML", aliases: [], category: "数据与文档" },
  { id: "http", label: "HTTP 请求", aliases: [], category: "配置与运维" },
  { id: "log", label: "日志", aliases: ["logs"], category: "配置与运维" },
  { id: "diff", label: "Diff 差异", aliases: ["patch"], category: "配置与运维" },
  { id: "markdown", label: "Markdown", aliases: ["md"], category: "数据与文档" },
  { id: "latex", label: "LaTeX 公式", aliases: ["tex"], category: "数据与文档" },
  { id: "mermaid", label: "Mermaid 图表", aliases: [], category: "数据与文档" },
];

const LANG_LABEL_INDEX: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const item of CODE_LANGUAGES) {
    map.set(item.id.toLowerCase(), item.label);
    for (const alias of item.aliases) {
      map.set(alias.toLowerCase(), item.label);
    }
  }
  return map;
})();

/** 获取代码语言的中文友好展示名（编辑器与阅读器共用）。 */
export function getCodeLangDisplayName(rawLang: string | null | undefined): string {
  if (!rawLang) return "纯文本";
  const cleaned = rawLang.trim().toLowerCase();
  if (!cleaned) return "纯文本";
  return LANG_LABEL_INDEX.get(cleaned) ?? rawLang.trim();
}

/**
 * 计算安全的围栏反引号串：长度至少 3，且严格大于文本内最长连续反引号长度。
 */
export function buildSafeFence(selectedText: string): string {
  let maxRun = 0;
  let current = 0;
  for (let i = 0; i < selectedText.length; i += 1) {
    if (selectedText[i] === "`") {
      current += 1;
      if (current > maxRun) maxRun = current;
    } else {
      current = 0;
    }
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

const RECENT_STORAGE_KEY = "of_recent_code_langs";
const MAX_RECENT = 5;

function loadRecentLangs(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && LANG_LABEL_INDEX.has(item.toLowerCase()))
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

function saveRecentLang(langId: string): void {
  try {
    const existing = loadRecentLangs().filter((id) => id !== langId);
    const next = [langId, ...existing].slice(0, MAX_RECENT);
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 忽略无痕模式或存储受限错误
  }
}

export interface LanguagePickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (langId: string) => void;
}

/**
 * 可搜索的代码块语言选择器：
 * - 默认纯文本，记住最近使用（最多 5 项）
 * - 支持语言 ID、展示名与常用别名搜索
 * - 完整键盘上下选择、Enter 确认、Esc 关闭
 */
export function LanguagePicker({ open, onOpenChange, onSelect }: LanguagePickerProps) {
  if (!open) return null;
  return (
    <LanguagePickerDialogBody
      onOpenChange={onOpenChange}
      onSelect={onSelect}
    />
  );
}

function LanguagePickerDialogBody({
  onOpenChange,
  onSelect,
}: {
  onOpenChange: (open: boolean) => void;
  onSelect: (langId: string) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [recentIds] = React.useState<string[]>(() => loadRecentLangs());
  const [activeIndex, setActiveIndex] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // 未搜索时将纯文本放第一位，再把最近使用置顶（去重）
      const byId = new Map(CODE_LANGUAGES.map((l) => [l.id, l]));
      const pinned: CodeLanguageOption[] = [];
      const seen = new Set<string>();
      const plain = byId.get("plaintext");
      if (plain) {
        pinned.push(plain);
        seen.add(plain.id);
      }
      for (const id of recentIds) {
        const match = byId.get(id);
        if (match && !seen.has(match.id)) {
          pinned.push(match);
          seen.add(match.id);
        }
      }
      const rest = CODE_LANGUAGES.filter((l) => !seen.has(l.id));
      return [...pinned, ...rest];
    }

    return CODE_LANGUAGES.filter(
      (lang) =>
        lang.id.toLowerCase().includes(q) ||
        lang.label.toLowerCase().includes(q) ||
        lang.aliases.some((alias) => alias.toLowerCase().includes(q)),
    );
  }, [query, recentIds]);

  const commitSelection = React.useCallback(
    (langId: string) => {
      saveRecentLang(langId);
      onSelect(langId);
      onOpenChange(false);
    },
    [onSelect, onOpenChange],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) =>
        filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = filtered[activeIndex];
      if (target) {
        commitSelection(target.id);
      } else if (query.trim()) {
        // 允许输入自定义未收录语言名（渲染层将自动降级为纯文本保留源码）
        commitSelection(query.trim().toLowerCase().replace(/[^a-z0-9_+#.-]/g, "") || "plaintext");
      }
    }
  };

  const recentSet = React.useMemo(() => new Set(recentIds), [recentIds]);

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="选择代码块语言"
      description="默认纯文本；输入语言名或别名（如 ts、py、ps1、tf、gql）即可快速筛选。"
      size="sm"
    >
      <div className="space-y-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--muted)]"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            data-autofocus
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="搜索语言，例如 TypeScript / Nginx / Mermaid…"
            aria-label="搜索代码块语言"
            className="w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] py-2 pr-3 pl-9 text-[14px] text-[var(--text)] placeholder:text-[var(--muted)] focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
          />
        </div>

        <div
          role="listbox"
          aria-label="代码语言列表"
          className="max-h-[300px] overflow-y-auto rounded-[var(--radius-control)] border border-[var(--border)] divide-y divide-[var(--border)]"
        >
          {filtered.length === 0 ? (
            <div className="px-3 py-5 text-center text-[13px] text-[var(--muted)] space-y-2">
              <p className="m-0">未匹配到内置高亮语言。</p>
              {query.trim() ? (
                <button
                  type="button"
                  onClick={() =>
                    commitSelection(
                      query.trim().toLowerCase().replace(/[^a-z0-9_+#.-]/g, "") || "plaintext",
                    )
                  }
                  className="of-press inline-flex items-center rounded-[5px] border border-[var(--border)] bg-[var(--soft)] px-3 py-1.5 text-[13px] text-[var(--text)] cursor-pointer"
                >
                  以纯文本标签「{query.trim()}」插入
                </button>
              ) : null}
            </div>
          ) : (
            filtered.map((lang, idx) => {
              const isActive = idx === activeIndex;
              const isRecent = !query.trim() && recentSet.has(lang.id);
              return (
                <button
                  key={lang.id}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => commitSelection(lang.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[14px] cursor-pointer",
                    isActive
                      ? "bg-[var(--soft)] font-medium text-[var(--text)]"
                      : "bg-[var(--surface)] text-[var(--text)]",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate">{lang.label}</span>
                    {lang.id !== "plaintext" ? (
                      <span className="font-mono text-[12px] text-[var(--muted)]">{lang.id}</span>
                    ) : (
                      <span className="rounded-[4px] bg-[var(--bg)] px-1.5 py-0 text-[11px] text-[var(--muted)]">
                        默认
                      </span>
                    )}
                    {isRecent ? (
                      <span className="inline-flex items-center gap-0.5 text-[11px] text-[var(--muted)]">
                        <Clock3 className="h-3 w-3" aria-hidden="true" />
                        最近
                      </span>
                    ) : null}
                  </span>
                  {isActive ? (
                    <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                  ) : (
                    <span className="shrink-0 text-[11px] text-[var(--muted)]">{lang.category}</span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </Dialog>
  );
}
