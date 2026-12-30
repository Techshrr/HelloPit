# HelloPit · OpenForum v1.2 RC.4.2 R5 — Markdown 支持矩阵与代码高亮语言清单

> 对应规范：`10-技术讨论与Markdown.md`、`11-讨论与排版验收.csv`（D01–D20）、`12-技术帖样本.md`。  
> 渲染引擎版本：`RENDER_VERSION = 2`（统一服务于主题、回复、编辑、楼主追加说明与实时预览）。

## 一、Markdown 语法支持矩阵

| 语法 / 能力 | 支持状态 | 实现与安全边界 | 验证依据 |
|---|---|---|---|
| ATX 标题 / 自动目录 / 同名锚点去重 | 已实现 | 经 `scopePrefix`（`t` / `c-{floor}` / `u-{id}`）隔离跨楼层与追加说明同名标题锚点 | `tests/unit/r5-markdown.test.ts`（9/9） |
| 粗体 / 斜体 / 删除线 / 嵌套引用 / 引用式链接 | 已实现 | CommonMark + GFM 完整解析；外链统一规范化为 `/jump/{ref}` 或预览态 `data-outbound-host` | `tests/unit/r5-markdown.test.ts` |
| 有序列表自定义起始编号（`ol[start]`） | 已实现 | 仅放行安全整数 `start` 属性 | `tests/unit/r5-markdown.test.ts` |
| 只读任务清单（GFM Task List） | 已实现 | 渲染为受控 `<span class="of-task-box">`（零 `<input>` 标签，防止交互态误导） | `tests/unit/r5-markdown.test.ts` |
| 管道表格 / 列对齐 / 转义竖线 | 已实现 | 使用受控 class `of-align-left/center/right`（零内联 `style=`） | `tests/unit/r5-markdown.test.ts` |
| GFM 提示块（NOTE / TIP / IMPORTANT / WARNING / CAUTION） | 已实现 | 统一 `1px` 语义边框 `.of-callout-*`，避免侧栏粗边视觉噪声 | `src/app/globals.css` / `r5-markdown.test.ts` |
| 脚注与双向往返链接 | 已实现 | 锚点带 `scopePrefix`，跨楼层互不冲突；含 `.fn-backref` 往返跳转 | `tests/unit/r5-markdown.test.ts` |
| 首行四空格缩进、Tab 与末尾硬换行保真 | 已实现 | `src/contracts/forum.ts`、`topics.ts`、`comments.ts`、`EditTopicClient.tsx`、`TopicAuthorToolbar.tsx` 均已移除正文 `.trim()`（仅 CRLF→LF）；码点计数统一 `[...v].length` | `r5-markdown.test.ts` + `r5-discussion-works.test.ts` |
| 数学公式（行内 `$...$` 与块级 `$$...$$`） | 已实现 | `katex@0.19.6`（`trust: false`、`maxSize: 10`、`maxExpand: 200`、自托管本地 `/vendor/katex/` 字体，零外网 CDN）；剥离 `<svg>`/`<script>`/内联 `style=`，用标准 MathML 呈现；防 `\$20`/`$20-$30`/跨段/代码内误解析；错误保留 `data-math-error="1"` 与源码 | `r5-markdown.test.ts` + `globals.css` |
| Mermaid 图表（`flowchart` / `sequenceDiagram`） | 已实现 | 纯函数解析与布局 + `sharp` 静态光栅化为 `data:image/png;base64,...`；仅 `img.of-mermaid-img` 允许 PNG data URI（普通图片严格拦截）；上限 16 KiB / 50 节点 / 100 边；拦截 `click`/`href`/`%%{init`/HTML/外链；折叠保留原始源码；**零 `<svg>` 泄漏** | `r5-markdown.test.ts`（含风险样例与 52 节点拦截） |
| 代码块单块体积与数量预算 | 已实现 | 精确按 `token.content` UTF-8 字节数（含结尾 LF）判定 `20,480 B` 边界；每篇最多高亮 `20` 块，超限块安全降级 plain 且不阻断后续正文 | `r5-markdown.test.ts`（`bytes-20479/20480/20481`、`blocks21`） |
| 嵌套围栏与提及提取（`@user`） | 已实现 | AST 级提取跳过 fenced code、嵌套围栏、行内代码、数学公式与 blockquote | `r5-markdown.test.ts` |
| 代码块阅读增强 | 已实现 | 复制、切换换行、行号显隐、24 行默认折叠、点击与 Shift 连选行号生成 `#code-r{rev}-b{blk}-L{s}-L{e}` 引用、旧版修订引用拦截提示、源文切换 | `TopicDetailClient.tsx` / `ReplyComposerClient.tsx` |
| 编辑器四模式与防竞态预览 | 已实现 | 编辑 / 预览 / 分栏 / 专注四模式；手机双页签；可搜语言选择器（默认纯文本+安全围栏）；一步撤销；`Ctrl/⌘+K` 编辑器内插链接（`stopPropagation`）；IME 保护；`previewSeqRef` + `AbortController` 防预览倒退 | `src/ui/editor/MarkdownEditor.tsx` |
| 跨设备阅读进度 | 已实现 | `topic_read_states` 表与 `POST /api/topics/{id}/read-state`，仅向上推进 `GREATEST` | `r5-discussion-works.test.ts` |
| XSS / 原始 HTML / 危险协议防护 | 已实现 | `sanitize-html` 严格白名单，剥离 `<script>`/`<svg>`/`<style>`/`<input>`/`on*`/`javascript:`/普通 `data:` 图片 | `r5-markdown.test.ts` |

## 二、代码高亮语言清单（`shiki@4.8.2` 按需懒加载，共 45 种规范语言）

> 普通无代码纯文本帖不初始化 Shiki（按需 `loadLanguage()` 懒加载并缓存）。

| 分组 | 规范 ID | 显示名 | 别名 |
|---|---|---|---|
| Web | `typescript` | TypeScript | `ts`, `typescript` |
| Web | `javascript` | JavaScript | `js`, `mjs`, `cjs`, `javascript` |
| Web | `tsx` | TSX | `tsx` |
| Web | `jsx` | JSX | `jsx` |
| Web | `html` | HTML | `html`, `htm` |
| Web | `css` | CSS | `css` |
| Web | `dart` | Dart | `dart` |
| Web | `vue` | Vue | `vue` |
| Backend | `python` | Python | `py`, `python` |
| Backend | `go` | Go | `go`, `golang` |
| Backend | `java` | Java | `java` |
| Backend | `php` | PHP | `php` |
| Backend | `csharp` | C# | `csharp`, `cs`, `c#` |
| Backend | `kotlin` | Kotlin | `kotlin`, `kt` |
| Backend | `ruby` | Ruby | `ruby`, `rb` |
| Backend | `scala` | Scala | `scala` |
| Systems | `rust` | Rust | `rs`, `rust` |
| Systems | `c` | C | `c`, `h` |
| Systems | `cpp` | C++ | `cpp`, `cc`, `cxx`, `hpp` |
| Systems | `swift` | Swift | `swift` |
| Systems | `lua` | Lua | `lua` |
| Data | `json` | JSON | `json`, `jsonc` |
| Data | `sql` | SQL | `sql`, `postgres`, `pgsql` |
| Data | `xml` | XML | `xml` |
| Data | `graphql` | GraphQL | `graphql`, `gql` |
| Data | `prisma` | Prisma | `prisma` |
| Data | `proto` | Protocol Buffers | `proto`, `protobuf` |
| DevOps | `bash` | Bash | `sh`, `bash`, `zsh` |
| DevOps | `shellscript` | Shell | `shell`, `shellscript` |
| DevOps | `yaml` | YAML | `yml`, `yaml` |
| DevOps | `toml` | TOML | `toml` |
| DevOps | `ini` | INI | `ini` |
| DevOps | `dockerfile` | Dockerfile | `docker`, `dockerfile` |
| DevOps | `powershell` | PowerShell | `powershell`, `ps1`, `pwsh` |
| DevOps | `nginx` | Nginx | `nginx`, `nginxconf` |
| DevOps | `terraform` | Terraform | `terraform`, `tf`, `hcl` |
| DevOps | `properties` | Properties | `properties`, `java-properties` |
| DevOps | `makefile` | Makefile | `makefile`, `make` |
| DevOps | `dotenv` | Dotenv | `dotenv`, `env` |
| Docs | `markdown` | Markdown | `md`, `markdown` |
| Docs | `diff` | Diff | `diff`, `patch` |
| Docs | `http` | HTTP | `http` |
| Docs | `log` | Log | `log` |
| Docs | `latex` | LaTeX | `latex`, `tex` |
| Docs | `mermaid` | Mermaid | `mermaid` |

### 明确未支持并安全降级的语言

| 请求标识 | 说明 |
|---|---|
| `caddy` | `shiki@4.8.2` 内置语法清单未包含 Caddyfile（`caddy`），已安全降级为纯文本并完整保留内容与复制能力。 |

## 三、性能基准与渲染采样（本地 Vitest 实测）

- 样本：`12-技术帖样本.md`（外部原样本模式与内置等价夹具双模式 9/9 通过）
- 最近一次单测实测：`冷渲染 425.2 ms / 热渲染 87.3 ms`、`RSS 240.2 MB → 294.6 MB`（6 代码块、3 高亮、2 Mermaid PNG、2 数学公式）。
- Alpine Web Docker 容器内中文 Mermaid PNG 实测：**已通过**（`node:24-alpine` 镜像含 `font-droid-nonlatin` 与 `fc-list`/`fc-cache`，本地与测试机容器均实测输出清晰中文节点无豆腐块；公网 `https://www.hellopit.com` 实拍证据见 `artifacts/rc42-r5/after-tech-topic-math-mermaid-1440.png`）。
- 视觉审查修复记录：
  - `48a6761`：补回 Tailwind v4 Preflight 清除的正文 `.of-prose ul/ol` 列表符号与嵌套圆点（验证图 `after-tech-topic-1440.png`）。
  - `aee524c`：显式覆盖 `katex.min.css` 高优先级 `.katex-display > .katex > .katex-html`，修复块级公式在零内联样式策略下重复显示两行的问题（验证图 `after-tech-topic-math-mermaid-1440.png`）。
