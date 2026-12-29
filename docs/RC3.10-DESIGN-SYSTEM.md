# OpenForum RC.3.10 全站设计系统与前台 UI/UX 精修规范

> 适用版本：OpenForum v1.2（RC.3.10 设计系统基线）  
> 设计模式：**Operate / Read**（高效率社区扫描 × 沉浸式长文阅读）  
> 核心参考：第一参考 V2EX 的高密度信息扫描效率，第二参考 NodeSeek 的社区讨论与互动质感；保持 OpenForum 通用可改名定位与默认简体中文。

---

## 1. 设计原则与克制红线

1. **熟悉感优先于奇观感（Earned Familiarity）**：界面工具应退居任务之后，不发明怪异控件，保持全站一致的按钮形状、表单词汇与图标线宽。
2. **分隔线替代嵌套卡片**：面板采用 `1px` 细边框（`var(--border)`）与 `10px` 圆角（`.of-panel`），列表项使用 `divide-y` 分隔，绝不堆叠多层卡片或使用“1px 边框 + 宽软阴影”的幽灵卡片。
3. **绝对禁令**：禁止大面积渐变、玻璃拟态（如 `backdrop-blur` 装饰）、巨型欢迎横幅、AI 模板风格、过度圆角、Unicode 字符充当图标、`transition: all`、`scale(0)` 入场动画与 `ease-in` 缓动。
4. **完整状态覆盖**：所有交互组件均具备默认、悬停（仅精准指针）、焦点环、按压态（`scale(0.97)`）、禁用、加载、空态与内联错误态。

---

## 2. 完整 Design Tokens 规范（`src/app/globals.css`）

### 2.1 表面与文字色彩令牌（明暗双主题均满足 WCAG AA+）

| 令牌 | 浅色模式 (`:root`) | 深色模式 (`[data-theme="dark"]`) | 用途 |
| --- | --- | --- | --- |
| `--bg` / `--canvas` | `#f3f5f7` | `#10161d` | 页面画布底层 |
| `--surface` | `#ffffff` | `#19212b` | 主内容面板、表单、顶栏 |
| `--soft` / `--surface-2` | `#edf1f5` | `#263342` | 次级表面、胶囊、表头、微标底色 |
| `--text` | `#192633` | `#ecf1f7` | 主正文与标题文字（对比度 >12:1） |
| `--muted` | `#586777` | `#acbaca` | 辅助元信息、时间、说明文字（对比度 ≥4.5:1） |
| `--border` | `#dfe5ea` | `#354352` | 1px 表面边框与列表分隔线 |
| `--border-strong` | `#c8d2dc` | `#495a6d` | 强调边界 |
| `--control` | `#7b8997` | `#8293a5` | 输入控件描边（对比度 ≥3:1） |
| `--accent` / `--on` | `#334155` / `#ffffff` | `#c4d4e9` / `#111b28` | 主操作按钮、激活指示与反向前景（禁止硬编码 `text-white`） |
| `--accent-soft` / `--accent-text` | `#e9eff5` / `#1e293b` | `#233142` / `#d6e4f5` | 导航激活底色与高对比高亮文字（随 4 套强调色联动） |
| `--link` | `#21599c` | `#9ac6ff` | 正文链接与交互链接 |
| `--focus` | `#2563eb` | `#8cbaff` | 2px 焦点环（`outline-offset: 2px`） |

### 2.2 四套访客可切换强调色（`data-accent`）

| 主题色 | 浅色 `--accent` / `--accent-soft` / `--accent-text` | 深色 `--accent` / `--accent-soft` / `--accent-text` |
| --- | --- | --- |
| `slate`（默认） | `#334155` / `#e9eff5` / `#1e293b` | `#c4d4e9` / `#233142` / `#d6e4f5` |
| `indigo` | `#4338ca` / `#eef2ff` / `#3730a3` | `#b9b7ff` / `#242548` / `#d1d0ff` |
| `emerald` | `#066347` / `#e7f6f0` / `#065f46` | `#76d2aa` / `#1a332b` / `#9ae4c3` |
| `amber` | `#8b490c` / `#fbf3e3` / `#78350f` | `#ffd190` / `#362917` / `#ffe0b2` |

### 2.3 身份、状态与代码块表面令牌

| 类别 | 浅色模式 | 深色模式 | 语义约束 |
| --- | --- | --- | --- |
| 楼主身份 `--op-*` | `#e8f1fb` / `#1c4f8c` / `#b7d0ec` | `var(--soft)` / `var(--link)` / `#3d5d82` | 仅标识本主题作者，与版主严格分离 |
| 版主 / 成功 `--mod-*` | `#e7f5ee` / `#0f5c40` / `#aed7c2` | `var(--soft)` / `var(--good)` / `#2f6953` | 盾形图标 + 中文文案，不得单靠颜色区分 |
| 警告 `--warn-*` | `#fbf4e4` / `#7c4a08` / `#e7cf9a` | `#332717` / `#ffd190` / `#6f5228` | 外链风险、补签提示、待审状态 |
| 危险 `--danger-*` | `#fcebec` / `#ac3038` / `#ecc1c4` | `#3a1f24` / `#ffa1a5` / `#783e46` | 拦截外链、表单校验错误、破坏性操作 |
| 代码块 `--code-*` | 底 `#f6f8fa` / 顶栏 `#ecf0f4` / 边 `#d8e0e7` | 底 `#141b24` / 顶栏 `#1e2835` / 边 `#314050` | 独立顶部工具栏 + 纯净横向滚动代码区 |
| 浏览器原生表面 | 选区 `#dbeafe`/`#0f172a`、`caret-color: var(--accent)` | 选区 `#264873`/`#f8fafc`、`caret-color: var(--accent)` | 统一 `::selection`、输入光标、`text-wrap: balance` 与下划线偏移 `3px` |

### 2.4 圆角、尺寸与阴影层级

- **圆角**：控件 `--radius-control: 6px`，面板 `--radius-panel: 10px`（兼容别名 `--radius-card`），头像 `50%`，微标 `4px`。
- **阴影**：常规面板仅声明 1px 边框；仅浮层 Popover/Toast 使用 `--shadow-md`，模态 Dialog 使用 `--shadow-lg`。
- **Lucide 图标规范**：统一线宽 `strokeWidth={1.8}`，通用操作 `18px`、导航 `20px`、密集工具与微标 `14–16px`，`currentColor`，纯装饰强制 `aria-hidden="true"`。

---

## 3. 排版与全视口响应式栅格

### 3.1 排版阶梯（固定 px 阶梯 + 访客三档正文字号）

- 字体栈：`system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`；等宽代码栈：`ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace`。
- 正文字号偏好：`sm: 15px` / `md: 16px`（默认） / `lg: 18px`，正文行高 `1.8`，阅读区最大宽度 `760px`（约 36–42 汉字）。
- 列表行规范：桌面最小高度 `74px`，头像 `36×36`，主题标题 `15–16px / 24px` 字重 `550`（最多两行，悬停可读完整 `title`），元信息 `13px / 20px`，数字与页码统一 `.of-num`（`tabular-nums`）。
- 表单控件：全站 `input / textarea / select` 强制 `font-size: max(1rem, 16px)`，彻底消除 iOS 移动端聚焦自动放大。

### 3.2 9 档视口响应式断点验证基线

| 视口宽度 | 顶栏高度 | 左右边距 | 首页三栏结构 | 详情页结构 | 关键保护约束 |
| --- | --- | --- | --- | --- | --- |
| `320 / 375 / 390 / 430px` | `52px` | `12px` | 单栏 + 左侧分区抽屉 + 右栏下沉 | 单栏 + 折叠目录 | 320px 零横滚；顶栏「登录」「注册」与 40 字站名不溢出；月历保持 7 列不挤压；代码块独立工具栏零遮挡 |
| `768px` | `52px` | `12px` | 单栏 + 抽屉 | 单栏 + 折叠目录 | 编辑器移动 Tab 切换编辑/预览 |
| `1024px` (`850–1099px`) | `64px` | `16px` | 顶部横向分区条 + 主列表 + `236px` 右栏 | `760px` 正文 + `236px` 吸顶目录 | 横向分区条可平滑滚动，主区零横滚 |
| `1280 / 1440 / 1920px` | `64px` | `24px` | `184px` 左栏 + `minmax(0,1fr)` + `260px` 右栏 | `760px` 正文 + `236px` 吸顶目录 | 支持 `compact (1060px)` / `default (1240px)` / `wide (1460px)` 宽度偏好 |

---

## 4. 核心组件与代码块重构规范

### 4.1 移动端代码块防遮挡重构（RC.3.9 #3 彻底根治）

- **结构改造**（`src/ui/forum/TopicDetailClient.tsx` + `src/app/globals.css`）：
  - `ProseWithCopy` 识别服务端生成的 `<div class="code-block" data-lang="...">` 或裸 `<pre>`，统一升级为 `.of-code-block.code-block`（严格保留 `.code-block` 类名兼容 E2E）；
  - 在 `<pre>` 之前插入独立顶部工具栏 `.of-code-block-header`（最小高度 `36px`，底色 `var(--code-header-bg)`，底部 `1px` 分隔线）：左侧显示格式化语言名（如 `TypeScript`、`Bash`、`SQL`、`JSON` 或默认「代码」），右侧常驻「复制」按钮（`.of-code-copy-btn`）；
  - 下方 `<pre>` 彻底去除 `padding-right: 60px` 与绝对定位浮层，独占纯净横向滚动区域，移动端 320px 下正文第一行零遮挡；
  - 剪贴板不可用或非安全上下文时，自动选中代码文本并提示「请按 Ctrl+C 复制」。
- **双主题语法高亮**：在 `globals.css` 补全与 `src/modules/community/render.ts` 白名单完全一致的 `.tok-*` 与 `[data-theme="dark"] .tok-d-*` 高对比配色。

### 4.2 基础原语与布局壳规范

- **Button / buttonClasses**：4 级语义层级（`primary` / `secondary` / `ghost` / `danger`），全部应用 `.of-press`（`scale(0.97)` 按压反馈），禁用 `transition: all`。
- **Field / Input / Textarea / Select**：常驻 `<label>`、`aria-invalid` + `aria-describedby`、聚焦边框平滑切换至 `var(--accent)`、错误态配合 `var(--danger)` 边框与轻浅底提示。
- **Toast 与 Cookie 横幅防遮挡**：`ToastProvider` 动态读取 `--of-cookie-banner-offset`，当底部 Cookie 横幅展示时自动上移安全间距；`CookieConsentBanner` 去除 `backdrop-blur-sm` 改用纯色高对比面板，且「全部拒绝」与「全部允许」视觉权重完全对等。
- **SiteHeader**：桌面搜索框内置 `/` 键帽提示（`.of-kbd`），输入态不劫持，Esc 失焦收起建议；320px 下优先保护站名与登录/注册可见。
- **MarkdownEditor**：新增快捷格式工具栏（加粗、行内代码、代码块、引用、链接），支持选区包裹与光标回焦，完整保留图片上传、桌面双栏实时预览、手机端 Tab 切换、IME 中文组合态禁误提交、2 秒防抖自动保存与 409 版本冲突双栏比对弹窗。

---

## 5. 动效与无障碍准则（Emil Design Engineering）

- **自定义缓动曲线**：`--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`、`--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)`、`--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`，严禁在 UI 中使用 `ease-in`。
- **时长控制**：悬停变色 `100–120ms`，按钮按压 `140ms`，弹出层/菜单 `150–160ms`，对话框/抽屉 `180–220ms`，均在 `300ms` 以内且仅动画化 `transform` / `opacity` / 色彩。
- **入场与起源**：Popover 使用 `transform-origin: var(--transform-origin)` 从触发点展开，Dialog 保持居中，全部从 `scale(0.95) + opacity: 0` 入场（严禁 `scale(0)`）。
- **精准指针与减弱动效**：悬停视觉效果统一包裹在 `@media (hover: hover) and (pointer: fine)` 中防止触屏粘滞；`@media (prefers-reduced-motion: reduce)` 移除一切位移与缩放（`transform: none`），仅保留温和透明度与色彩过渡，并停止骨架屏脉冲。
- **无障碍底线**：2px 焦点环、`aria-current` 导航标识、破坏性对话框默认聚焦取消、`/jump/[ref]` 默认焦点位于返回链接、`/check-in` 7 列 `role="grid"` 方向键漫游。

---

## 6. 全站 19 类前台与异常页面精修清单

| # | 页面 / 模块类别 | 覆盖路径 / 组件 | RC.3.10 精修重点 |
| --- | --- | --- | --- |
| 1 | 首页与高密度主题列表 | `src/app/page.tsx`、`TopicListView.tsx`、`HomePageShell.tsx` | V2EX 扫描感：标题字重 550、活跃度区分的等宽回复胶囊、分类色点、320px 紧凑间距与零横滚 |
| 2 | 分类节点页 | `src/app/c/[slug]/page.tsx` | 面包屑、问答/停用微标、关注按钮、本区版主名录与统一列表壳 |
| 3 | 标签聚合页 | `src/app/tag/[slug]/page.tsx` | 标签计数等宽、关注标签按钮与统一列表壳 |
| 4 | 帖子详情内容与代码块 | `TopicDetailClient.tsx`、`DetailShell.tsx`、`FloorPreviewLink.tsx` | 代码块独立顶部工具栏彻底消除遮挡、补齐 Shiki 双主题高亮、举报选择框 16px 统一、吸顶目录与楼层悬浮预览 |
| 5 | 帖子回复器与楼主工具 | `ReplyComposerClient.tsx`、`TopicAuthorToolbar.tsx` | 引用楼层平滑回焦、身份与范围提示清晰 |
| 6 | 发布与编辑主题 | `src/app/new/**`、`src/app/t/[id]/edit/**`、`MarkdownEditor.tsx` | 编辑器快捷格式工具栏、双栏并排预览、标签联想、2s 自动保存与 409 冲突对比 |
| 7 | 站内搜索页 | `src/app/search/page.tsx` | 全部筛选表单升级为 16px 防移动端缩放、结果列表统一 `of-hover-row` 交互节奏 |
| 8 | 用户公开主页 | `src/app/u/[username]/**` | 统一 `.of-panel` 面板、修复缺失 Token、主题列表增加右侧等宽回复数胶囊 |
| 9 | 账号设置中心（6 子页） | `src/app/settings/**`、`SettingsNav.tsx` | `SettingsNav` 统一纳入「版主辖区」、全部面板统一 `.of-panel`、修复缺失的 `--accent-soft`/`--accent-text` |
| 10 | 隐私确认与数据导出注销 | `src/ui/privacy/PrivacyConfirmClient.tsx` | 清除硬编码 `amber-*`、统一语义令牌与 16px 表单字号 |
| 11 | 收藏 / 草稿 / 关注 / 通知 | `bookmarks`、`drafts`、`following`、`notifications` | 统一面板边框、等宽时间/计数、清晰空态与确认弹窗 |
| 12 | 我的主题与管理申请 | `src/app/me/posts/MyPostsClient.tsx` | 将申请类型裸英文（`lock`/`move`/`pin` 等）统一转为简体中文 |
| 13 | 成长中心与经验账本 | `src/app/growth/**`、`GrowthSubNav.tsx`、`MemberGrowthCard.tsx` | 等级进度可读数值、账本明细等宽对齐、隐私可见性即时反馈 |
| 14 | 每日签到 7 列月历 | `src/app/check-in/CheckInCalendarClient.tsx` | 优化 320px 窄屏面板内边距与格间距，保持 7 列 `role="grid"` 与键盘方向键无缝导航 |
| 15 | 任务中心 | `src/app/tasks/TasksClient.tsx` | 清晰进度条、等宽目标比、分类筛选激活态 |
| 16 | 抽奖列表 / 详情 / 发起 / 评论参抽 | `giveaways/**`、`GiveawayDetailClient`、`GiveawayEntryCard`、`GiveawayNewClient` | 统一状态微标中文映射、筛选条 `of-press` 与 `aria-current`、严格保留 E2E 文案 |
| 17 | 我的抽奖与中奖领奖页 | `src/app/me/giveaways/**`、`AwardClaimClient.tsx`、`labels.ts` | 彻底清除 `entered`/`button`/`offered` 等裸英文状态枚举，全部统一简体中文 |
| 18 | 外链跳转 / 法律 / 公开裁决 / 申诉 / 版主工作台 | `JumpCard`、`OutboundReportForm`、`LegalDocumentView`、`RulingsListView`、`AppealsClient`、`appeals/[id]`、`ModerationSettingsClient`、`ModWorkbenchClient` | Lucide 替代 Unicode 符号、修复暗色模式 `text-white` 对比度 bug、清除裁决与申诉裸英文 `kind`/`decision`、版主操作区清晰展示身份/范围/影响对象 |
| 19 | 关于 / 开源鸣谢 / 404 / 错误 / 维护页 | `about`、`credits`、`not-found.tsx`、`error.tsx`、`maintenance/page.tsx` | 统一动态 `SiteBrand`、清晰状态图标与恢复操作路径 |

---

## 7. Emil Design Engineering 风格 Before / After 对比表

| Before | After | Why |
| --- | --- | --- |
| 代码块复制按钮 `absolute top-2 right-2` 浮在 `<pre>` 内部并硬留 `padding-right: 60px` | 独立顶部工具栏 `.of-code-block-header`（左语言名、右复制按钮）+ 下方纯净横向滚动 `<pre>` | 彻底根治移动端 320px/390px 复制按钮遮挡正文第一行的问题，同时保留 `.code-block` 兼容性 |
| 服务端 Shiki 输出 `.tok-*` / `.tok-d-*` 但全局样式缺失对应配色 | 在 `globals.css` 补全明暗双主题高对比度 `.tok-*` 语法高亮样式 | 释放已有服务端安全高亮能力，显著提升技术讨论代码可读性 |
| `JumpCard` 与 `LegalDocumentView` 主按钮使用 `bg-[var(--accent)] text-white` | 统一改为 `bg-[var(--accent)] text-[var(--on)]` | 深色模式下 `--accent` 为浅色（`#c4d4e9`），硬编码 `text-white` 会导致白字浅底对比度失效 |
| 多处组件引用未定义变量 `--accent-soft` / `--accent-text` / `--surface-2` / `--radius-card` | 在 `globals.css` 系统补全 4 套强调色的明暗 `--accent-soft`/`--accent-text` 令牌，并在组件层收敛到 `.of-panel` 与标准变量 | 消除设置导航、个人主页头像与法律侧栏激活态透明失色问题 |
| `CookieConsentBanner` 使用 `bg-[var(--surface)]/95 backdrop-blur-sm` 且 Toast 固定 `bottom-4` | 改用纯色不透明 `bg-[var(--surface)]` + 柔和顶投影，Toast 动态跟随 `calc(16px + var(--of-cookie-banner-offset))` | 拒绝无意义玻璃拟态，同时防止访客首屏提示被 Cookie 横幅遮挡 |
| `JumpCard` 使用 Unicode 字符 `↗` / `!` / `×` / `○` 表示状态 | 统一替换为 Lucide `ExternalLink` / `AlertTriangle` / `ShieldAlert` / `CircleAlert` / `Clock`（1.8px 描边） | 保持全站图标体系线宽与几何风格一致，避免系统字体回退造成视觉割裂 |
| `ModWorkbenchClient` 与 `GiveawayNewClient` 使用 `transition-colors`；`ForumShell` 激活项叠 `shadow-xs` + 1px 边框 | 统一改用 `.of-press` / `.of-hover-row`（仅精准指针悬停），移除边框与微阴影重叠的幽灵浮雕 | 符合单层浮雕原则与触屏防粘滞规范，保持 100–160ms 干脆反馈 |
| `me/giveaways`、`AwardClaimClient`、`MyPostsClient`、`RulingsListView`、`appeals/[id]` 残留裸英文状态/类型枚举 | 统一通过中文标签映射表渲染（如「已参与」「指定口令评论」「申请锁定」「主题举报」） | 保证默认简体中文全站一致性，消除生硬开发期枚举泄漏 |
| `src/app/search/page.tsx` 与 `PrivacyConfirmClient` 表单输入使用 `text-[14px]` | 统一升级为 `text-[16px]`（配合 `placeholder:text-[13px]`） | 避免移动端 iOS Safari 聚焦输入框时触发页面自动缩放 |
| 浏览器原生 `::selection`、输入框光标色与标题换行均采用浏览器默认 | 定制与主题和谐的 `::selection`、`caret-color: var(--accent)`、`text-wrap: balance` 与 `text-underline-offset: 3px` | 补齐“看不见的细节”，让整站阅读与交互具备统一的设计工程完成度 |
