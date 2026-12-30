import { createHighlighter, type Highlighter, type ThemedToken } from "shiki";

/**
 * OpenForum 统一代码语言清单（与 shiki@4.8.2 bundledLanguages 逐一核实）。
 * - 保留原有全部 23 个语言 ID 及全部旧别名；
 * - 扩充常用后端、配置、终端、样式与标记语言；
 * - 按需调用 loadCodeLanguage() 懒加载并缓存单个语言，严禁启动时全量加载或动态拼接用户输入路径。
 */

export type CodeLanguageGroup =
  | "web"
  | "backend"
  | "systems"
  | "data"
  | "devops"
  | "docs";

export interface CodeLanguageSpec {
  readonly id: SupportedCodeLanguageId;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly group: CodeLanguageGroup;
}

/** 全部受支持的规范 Shiki 语言 ID（前 23 项为原有基线）。 */
export const HIGHLIGHT_LANG_WHITELIST = [
  // 原有 23 项
  "typescript",
  "javascript",
  "tsx",
  "jsx",
  "json",
  "bash",
  "shellscript",
  "sql",
  "python",
  "go",
  "rust",
  "html",
  "css",
  "yaml",
  "markdown",
  "diff",
  "xml",
  "toml",
  "ini",
  "c",
  "cpp",
  "java",
  "dockerfile",
  // R5 扩充（已在 shiki@4.8.2 bundledLanguages 核实存在）
  "php",
  "csharp",
  "kotlin",
  "swift",
  "dart",
  "vue",
  "powershell",
  "nginx",
  "terraform",
  "properties",
  "graphql",
  "prisma",
  "proto",
  "ruby",
  "scala",
  "lua",
  "makefile",
  "dotenv",
  "http",
  "log",
  "latex",
  "mermaid",
] as const;

export type SupportedCodeLanguageId = (typeof HIGHLIGHT_LANG_WHITELIST)[number];

/** 用户提出但在 shiki@4.8.2 bundledLanguages 中不存在的语言，保留纯文本降级并明确说明。 */
export const UNSUPPORTED_REQUESTED_LANGS = ["caddy"] as const;

export const UNSUPPORTED_REQUESTED_LANG_NOTES: Record<
  (typeof UNSUPPORTED_REQUESTED_LANGS)[number],
  string
> = {
  caddy: "shiki@4.8.2 内置语法清单未包含 Caddyfile（caddy），已安全降级为纯文本保留完整内容。",
};

export const CODE_LANGUAGES: readonly CodeLanguageSpec[] = [
  { id: "typescript", label: "TypeScript", aliases: ["ts", "typescript"], group: "web" },
  { id: "javascript", label: "JavaScript", aliases: ["js", "mjs", "cjs", "javascript"], group: "web" },
  { id: "tsx", label: "TSX", aliases: ["tsx"], group: "web" },
  { id: "jsx", label: "JSX", aliases: ["jsx"], group: "web" },
  { id: "json", label: "JSON", aliases: ["json", "jsonc"], group: "data" },
  { id: "bash", label: "Bash", aliases: ["sh", "bash", "zsh"], group: "devops" },
  { id: "shellscript", label: "Shell", aliases: ["shell", "shellscript"], group: "devops" },
  { id: "sql", label: "SQL", aliases: ["sql", "postgres", "pgsql"], group: "data" },
  { id: "python", label: "Python", aliases: ["py", "python"], group: "backend" },
  { id: "go", label: "Go", aliases: ["go", "golang"], group: "backend" },
  { id: "rust", label: "Rust", aliases: ["rs", "rust"], group: "systems" },
  { id: "html", label: "HTML", aliases: ["html", "htm"], group: "web" },
  { id: "css", label: "CSS", aliases: ["css"], group: "web" },
  { id: "yaml", label: "YAML", aliases: ["yml", "yaml"], group: "devops" },
  { id: "markdown", label: "Markdown", aliases: ["md", "markdown"], group: "docs" },
  { id: "diff", label: "Diff", aliases: ["diff", "patch"], group: "docs" },
  { id: "xml", label: "XML", aliases: ["xml"], group: "data" },
  { id: "toml", label: "TOML", aliases: ["toml"], group: "devops" },
  { id: "ini", label: "INI", aliases: ["ini"], group: "devops" },
  { id: "c", label: "C", aliases: ["c", "h"], group: "systems" },
  { id: "cpp", label: "C++", aliases: ["cpp", "cc", "cxx", "hpp"], group: "systems" },
  { id: "java", label: "Java", aliases: ["java"], group: "backend" },
  { id: "dockerfile", label: "Dockerfile", aliases: ["docker", "dockerfile"], group: "devops" },
  // R5 新增语言
  { id: "php", label: "PHP", aliases: ["php"], group: "backend" },
  { id: "csharp", label: "C#", aliases: ["csharp", "cs", "c#"], group: "backend" },
  { id: "kotlin", label: "Kotlin", aliases: ["kotlin", "kt"], group: "backend" },
  { id: "swift", label: "Swift", aliases: ["swift"], group: "systems" },
  { id: "dart", label: "Dart", aliases: ["dart"], group: "web" },
  { id: "vue", label: "Vue", aliases: ["vue"], group: "web" },
  { id: "powershell", label: "PowerShell", aliases: ["powershell", "ps1", "pwsh"], group: "devops" },
  { id: "nginx", label: "Nginx", aliases: ["nginx", "nginxconf"], group: "devops" },
  { id: "terraform", label: "Terraform", aliases: ["terraform", "tf", "hcl"], group: "devops" },
  { id: "properties", label: "Properties", aliases: ["properties", "java-properties"], group: "devops" },
  { id: "graphql", label: "GraphQL", aliases: ["graphql", "gql"], group: "data" },
  { id: "prisma", label: "Prisma", aliases: ["prisma"], group: "data" },
  { id: "proto", label: "Protocol Buffers", aliases: ["proto", "protobuf"], group: "data" },
  { id: "ruby", label: "Ruby", aliases: ["ruby", "rb"], group: "backend" },
  { id: "scala", label: "Scala", aliases: ["scala"], group: "backend" },
  { id: "lua", label: "Lua", aliases: ["lua"], group: "systems" },
  { id: "makefile", label: "Makefile", aliases: ["makefile", "make"], group: "devops" },
  { id: "dotenv", label: "Dotenv", aliases: ["dotenv", "env"], group: "devops" },
  { id: "http", label: "HTTP", aliases: ["http"], group: "docs" },
  { id: "log", label: "Log", aliases: ["log"], group: "docs" },
  { id: "latex", label: "LaTeX", aliases: ["latex", "tex"], group: "docs" },
  { id: "mermaid", label: "Mermaid", aliases: ["mermaid"], group: "docs" },
];

/** 别名 → 规范语言 ID 静态查表（兼容旧别名并避免原型链污染）。 */
export const LANG_ALIASES: Readonly<Record<string, SupportedCodeLanguageId>> = Object.freeze(
  CODE_LANGUAGES.reduce<Record<string, SupportedCodeLanguageId>>((acc, spec) => {
    acc[spec.id] = spec.id;
    for (const alias of spec.aliases) {
      acc[alias] = spec.id;
    }
    return acc;
  }, Object.create(null)),
);

const LANG_SPEC_MAP = new Map<SupportedCodeLanguageId, CodeLanguageSpec>(
  CODE_LANGUAGES.map((spec) => [spec.id, spec]),
);

const LANG_ALIAS_MAP = new Map<string, SupportedCodeLanguageId>(
  Object.entries(LANG_ALIASES) as Array<[string, SupportedCodeLanguageId]>,
);

/** 根据用户输入围栏语言标识（忽略大小写）解析规范 Shiki ID。 */
export function resolveCodeLanguage(rawLang: string): SupportedCodeLanguageId | null {
  if (!rawLang) return null;
  const key = rawLang.trim().toLowerCase();
  return LANG_ALIAS_MAP.get(key) ?? null;
}

/** 获取语言展示名；未知语言返回原始标签或 "纯文本"。 */
export function getCodeLanguageLabel(rawLang: string): string {
  const canonical = resolveCodeLanguage(rawLang);
  if (canonical) {
    return LANG_SPEC_MAP.get(canonical)?.label ?? canonical;
  }
  const trimmed = rawLang.trim();
  return trimmed.length > 0 ? trimmed : "纯文本";
}

/** 判断某规范语言 ID 是否属于受控白名单（防止用户输入驱动任意导入）。 */
export function isSupportedCodeLanguageId(id: string): id is SupportedCodeLanguageId {
  return LANG_SPEC_MAP.has(id as SupportedCodeLanguageId);
}

/**
 * 双主题 github-light / github-dark 有限 CSS 类映射（零内联 style）。
 * 覆盖原有与新增语言在 shiki@4.8.2 中常见的颜色 hex。
 */
export const LIGHT_COLOR_CLASS_MAP: Readonly<Record<string, string>> = {
  // 关键字 / 控制流
  "#d73a49": "tok-kw",
  "#cf222e": "tok-kw",
  "#a0111f": "tok-kw",
  // 字符串
  "#032f62": "tok-str",
  "#0a3069": "tok-str",
  // 注释
  "#6a737d": "tok-cmt",
  "#6e7781": "tok-cmt",
  "#57606a": "tok-cmt",
  // 数字 / 常量 / 属性
  "#005cc5": "tok-num",
  "#0550ae": "tok-num",
  "#116644": "tok-num",
  // 函数 / 实体
  "#6f42c1": "tok-fn",
  "#8250df": "tok-fn",
  "#6639ba": "tok-fn",
  // 变量 / 参数 / 类型
  "#e36209": "tok-var",
  "#953800": "tok-var",
  "#bc4c00": "tok-var",
  // 标签 / Diff 新增
  "#22863a": "tok-tag",
  "#116329": "tok-tag",
  "#28a745": "tok-tag",
  // 删除 / 错误
  "#b31d28": "tok-del",
  "#82071e": "tok-del",
  "#cb2431": "tok-del",
  // 普通文本
  "#24292e": "tok-plain",
  "#24292f": "tok-plain",
  "#1f2328": "tok-plain",
  "#1b1f23": "tok-plain",
};

export const DARK_COLOR_CLASS_MAP: Readonly<Record<string, string>> = {
  // 关键字
  "#f97583": "tok-d-kw",
  "#ff7b72": "tok-d-kw",
  "#ff9492": "tok-d-kw",
  // 字符串
  "#9ecbff": "tok-d-str",
  "#a5d6ff": "tok-d-str",
  "#dbedff": "tok-d-str",
  // 注释
  "#6a737d": "tok-d-cmt",
  "#8b949e": "tok-d-cmt",
  "#9198a1": "tok-d-cmt",
  // 数字 / 常量
  "#79b8ff": "tok-d-num",
  "#79c0ff": "tok-d-num",
  // 函数 / 实体
  "#b392f0": "tok-d-fn",
  "#d2a8ff": "tok-d-fn",
  // 变量 / 类型
  "#ffab70": "tok-d-var",
  "#ffa657": "tok-d-var",
  // 标签 / Diff 新增
  "#85e89d": "tok-d-tag",
  "#7ee787": "tok-d-tag",
  "#3fb950": "tok-d-tag",
  // 删除 / 错误
  "#fdaeb7": "tok-d-del",
  "#f85149": "tok-d-del",
  "#ffa198": "tok-d-del",
  // 普通文本
  "#e1e4e8": "tok-d-plain",
  "#c9d1d9": "tok-d-plain",
  "#e6edf3": "tok-d-plain",
};

export const ALLOWED_TOKEN_CLASSES = [
  "tok-kw",
  "tok-str",
  "tok-cmt",
  "tok-num",
  "tok-fn",
  "tok-var",
  "tok-tag",
  "tok-del",
  "tok-plain",
  "tok-d-kw",
  "tok-d-str",
  "tok-d-cmt",
  "tok-d-num",
  "tok-d-fn",
  "tok-d-var",
  "tok-d-tag",
  "tok-d-del",
  "tok-d-plain",
  "tok-b",
  "tok-i",
] as const;

/**
 * 将 Shiki 4.8.2 ThemedToken 映射为有限 CSS 类集合。
 * 兼容 token.color 为空而实际颜色位于 token.htmlStyle.color / --shiki-light 的情况。
 */
export function mapTokenClasses(token: ThemedToken): string[] {
  const classes: string[] = [];
  const style = (token as { htmlStyle?: Record<string, string> }).htmlStyle;
  const lightHex = (token.color ?? style?.color ?? style?.["--shiki-light"])?.toLowerCase();
  const darkHex = style?.["--shiki-dark"]?.toLowerCase();

  const lightCls = lightHex ? (LIGHT_COLOR_CLASS_MAP[lightHex] ?? "tok-plain") : "tok-plain";
  classes.push(lightCls);

  if (darkHex) {
    const darkCls = DARK_COLOR_CLASS_MAP[darkHex];
    if (darkCls) classes.push(darkCls);
  }

  let isItalic = false;
  let isBold = false;
  if (token.fontStyle) {
    isItalic = (token.fontStyle & 1) !== 0;
    isBold = (token.fontStyle & 2) !== 0;
  } else if (style) {
    if (style["font-style"] === "italic") isItalic = true;
    if (style["font-weight"] === "bold" || style["font-weight"] === "700" || style["font-weight"] === "600") {
      isBold = true;
    }
  }
  if (isItalic) classes.push("tok-i");
  if (isBold) classes.push("tok-b");
  return classes;
}

let highlighterPromise: Promise<Highlighter> | null = null;
const loadedLangs = new Set<string>();
const pendingLangLoads = new Map<SupportedCodeLanguageId, Promise<void>>();

/**
 * 懒初始化 Shiki 实例（初始语言表为空，普通无代码帖绝不触发加载）。
 */
export async function getShikiHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: ["github-light", "github-dark"],
      langs: [],
    }).catch((err) => {
      highlighterPromise = null;
      throw err;
    });
  }
  return highlighterPromise;
}

/**
 * 按需加载并缓存单个白名单语言（严格禁止由用户输入直接决定模块路径）。
 */
export async function loadLanguage(lang: SupportedCodeLanguageId): Promise<Highlighter> {
  if (!isSupportedCodeLanguageId(lang)) {
    throw new Error(`Unsupported code language: ${lang}`);
  }
  const highlighter = await getShikiHighlighter();
  if (loadedLangs.has(lang)) {
    return highlighter;
  }

  // 检查是否已作为其他语言的依赖加载过
  const alreadyLoaded = highlighter.getLoadedLanguages();
  if (alreadyLoaded.includes(lang)) {
    loadedLangs.add(lang);
    return highlighter;
  }

  let loadPromise = pendingLangLoads.get(lang);
  if (!loadPromise) {
    loadPromise = highlighter
      .loadLanguage(lang)
      .then(() => {
        loadedLangs.add(lang);
      })
      .finally(() => {
        pendingLangLoads.delete(lang);
      });
    pendingLangLoads.set(lang, loadPromise);
  }
  await loadPromise;
  return highlighter;
}

/** 返回当前进程是否已初始化 Shiki 高亮器（供测试与性能诊断使用）。 */
export function isShikiInitialized(): boolean {
  return highlighterPromise !== null;
}

/** 返回当前已按需加载的白名单语言列表（供测试验证懒加载行为）。 */
export function getLoadedCodeLanguages(): string[] {
  return [...loadedLangs];
}
