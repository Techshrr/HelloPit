# HelloPit · OpenForum v1.2 RC.4.2 R5 实机脱敏验收截图索引

> 采样目标：`https://www.hellopit.com`（授权测试机 `2 vCPU / 7.7 GiB RAM / 30 GB SSD`，部署分支 `feat/rc42-play`）。  
> 全部截图均为人工逐张 `read_file` 视觉复核的真实浏览器渲染图，**零真实凭据、零令牌、零恢复码、零本机绝对路径、零个人隐私信息**。  
> 全部 26 张改后截图均实测 `overflow = 0`（无横向滚动条）。

## 一、改前基线截图（`baseline-before/`，7 张，RC.4.1 @ `c8bc9af`）

| 文件 | 路由 | 视口 | 说明 |
|---|---|---|---|
| `baseline-before/before-home-320-first-fold.png` | `/` | 320×640 | 改前首页移动端首屏 |
| `baseline-before/before-home-390-first-fold.png` | `/` | 390×844 | 改前首页移动端首屏 |
| `baseline-before/before-home-1440-first-fold.png` | `/` | 1440×900 | 改前首页桌面端首屏 |
| `baseline-before/before-category-general-1440.png` | `/c/general` | 1440×900 | 改前分类页 |
| `baseline-before/before-login-1440.png` | `/login` | 1440×900 | 改前登录页 |
| `baseline-before/before-register-1440.png` | `/register` | 1440×900 | 改前注册页 |
| `baseline-before/before-search-1440.png` | `/search` | 1440×900 | 改前搜索页 |

## 二、改后实机截图（26 张，RC.4.2 R5 · `aee524c`）

### 品牌通用性对照与多视口首页

| 文件 | 路由 | 视口 / 状态 | 验证要点 |
|---|---|---|---|
| `after-brand-openforum-default-1440.png` | `/` | 1440×900 · 默认 OpenForum | 无自定义图标、仓库零硬编码品牌回退正常 |
| `after-brand-40chars-320.png` | `/` | 320×640 · 40 字名/长短名 | 无图标模式下安全截断、不叠印右侧 `⌘` 与主题按钮 |
| `after-home-320.png` | `/` | 320×640 · 浅色 / HelloPit | 紧凑屏横标 `max-w-[116px]` 留白舒适、零横滚 |
| `after-home-390.png` | `/` | 390×844 · 浅色 / HelloPit | 手机端首屏列表密度清晰 |
| `after-home-768.png` | `/` | 768×1024 · 浅色 / HelloPit | 平板端单列过渡自然 |
| `after-home-1024.png` | `/` | 1024×768 · 浅色 / HelloPit | 窄桌面横排分类胶囊与双栏主次清晰 |
| `after-home-1440.png` | `/` | 1440×900 · 浅色 / HelloPit | 经典三栏讨论首页、浅色透明 PNG Logo、左栏去重、右栏间距修复 |
| `after-home-1440-dark.png` | `/` | 1440×900 · 深色 / HelloPit | 深色透明 PNG Logo 清晰、深色语义令牌对比度良好 |
| `after-home-1440-zoom200.png` | `/` | 720×450 @ 2x（200% 缩放等效） | 缩放下零横滚、核心导航与列表可读 |
| `after-home-1920.png` | `/` | 1920×1080 · 浅色 / HelloPit | 宽屏居中容器与左右留白协调 |

### 技术讨论与 Markdown 渲染增强

| 文件 | 路由 | 视口 / 状态 | 验证要点 |
|---|---|---|---|
| `after-tech-topic-1440.png` | `/t/[样本]` | 1440×900 · 顶部 | 双栏详情、同名标题独立目录锚点、楼主胶囊、`3.`/`4.` 序号与嵌套圆点、只读复选框与表格 |
| `after-tech-topic-code-1440.png` | `/t/[样本]` | 1440×900 · 代码块区 | `TypeScript 6 行`、`Diff 差异 2 行` 语法高亮、红绿行背景、行号与右上工具栏（换行/隐藏行号/复制） |
| `after-tech-topic-math-mermaid-1440.png` | `/t/[样本]` | 1440×900 · 公式与图表区 | 未知语言保留 `<section>` 与连续空格、行内公式与 `$20` 区分、块级公式单次 MathML 呈现、Alpine 容器中文 Mermaid PNG 清晰无豆腐块 |

### 互动作品与官方示例（`features.works = true`）

| 文件 | 路由 | 视口 / 状态 | 验证要点 |
|---|---|---|---|
| `after-samples-1440.png` | `/samples` | 1440×900 · 未启动 | 四款受控模块标明「官方示例 · 仅本地运行」，点击前不自动执行 |
| `after-samples-tide-zero-1440.png` | `/samples` | 1440×900 · 潮汐运行中 | `freq=3, phase=180°` 叠加峰值严格显示 `0.00` |
| `after-discover-1440.png` | `/discover` | 1440×900 | 编辑精选「纸翼穿越轨迹实验 v0.4」卡片与入口清晰 |
| `after-works-1440.png` | `/works` | 1440×900 | 按类型/交付方式筛选，仅展示已通过审核的公开作品 |

### 交互面板、认证与搜索

| 文件 | 路由 | 视口 / 状态 | 验证要点 |
|---|---|---|---|
| `after-cmdk-1440.png` | `/` | 1440×900 · `Ctrl+K` 面板 | `cmdk` 命令面板分组合理、键盘提示完整 |
| `after-appearance-dialog-1440.png` | `/` | 1440×900 · 显示偏好 | 主题/强调色/字号/宽度分组间距 `>= 12px` |
| `after-login-1440.png` | `/login` | 1440×900 | 无未启用第三方登录误导文案、无开发提示残留 |
| `after-register-closed-1440.png` | `/register` | 1440×900 | 法律文档未发布时 fail-closed 拒绝开放新注册，保留登录入口 |
| `after-search-1440.png` | `/search?q=markdown` | 1440×900 | 私密站点诚实提示「站内搜索暂未对访客开放」，无开发术语泄漏 |

### 管理后台与关闭态回退

| 文件 | 路由 | 视口 / 状态 | 验证要点 |
|---|---|---|---|
| `after-admin-overview-1440.png` | `/admin` | 1440×900 · 站长会话 | 待处理/社区动态/系统运行三层分离，备份健康区诚实标注「未达 15 分钟目标（无 WAL）」与异机「待配置」 |
| `after-admin-works-1440.png` | `/admin/works` | 1440×900 · 站长会话 | 五栏安全审核队列、禁自审警示与四范围紧急停用控制面板 |
| `after-works-disabled-home-1440.png` | `/` | 1440×900 · `works = false` | 关闭扩展后回归纯通用论坛，顶栏隐藏「作品/发现」且历史主题仍可读 |
| `after-works-disabled-samples-1440.png` | `/samples` | 1440×900 · `works = false` | 诚实展示「官方体验示例页暂未开启」与返回讨论首页入口 |
