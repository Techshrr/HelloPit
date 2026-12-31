# RC.4.2 R5.1 验收截图索引（已脱敏）

本目录收录 HelloPit · OpenForum v1.2 RC.4.2 R5.1 复核与补修阶段的 14 张实拍截图，严格分为「本地隔离登录态功能闭环」与「授权测试站公网只读复验」两组。全部图片均经人工 `read_file` 逐张复核，确认无密码、私钥、恢复码、测试令牌、真实 IP、个人隐私或本机绝对路径，且未向公网测试站发布任何虚构帖子、评论或作品。

## 一、本地隔离库登录态闭环截图（Chromium `1440×900`，由 `tests/e2e/r51-authenticated-journeys.spec.ts` 生成）

| 文件名 | 路由 / 场景 | 身份 | 验证要点与目检结论 |
| --- | --- | --- | --- |
| `r51-01-code-cite-highlight.png` | `/t/{id}?page=2&cite=c-{id}-r1-b1-L2-L3` | 隔离管理员 | 第 31 楼代码行 `L2-L3` 精确蓝底高亮、`引用 L2-L3` 按钮、脚注 `[1]` 与 `↩` 回链清晰，第 32 楼跨页引用卡片渲染正常，零重复 ID、零溢出。 |
| `r51-04-work-version-dialog.png` | `/t/{id}`（新建版本对话框） | 隔离作品作者 | 纸翼飞行 `paper-wing` 参数调至 `92px`、诚实展示未开启图片扫描提示、权利确认勾选框及「已标记为「已采纳」」提示正常（弹窗内滚至滑块区段）。 |
| `r51-06-work-report-dialog.png` | `/t/{id}?version=v1.2&reportWork=1` | 隔离普通成员 | 风险举报弹窗精确绑定历史版本 `v1.2`（而非最新版 `v1.4`），原因下拉、补充说明与取消/提交按钮排版整洁。 |

## 二、授权测试站公网只读复验截图（`https://www.hellopit.com`，候选版本 `2f5d284`，未发布任何虚构内容）

| 文件名 | 路由 | 视口 | 主题 | 验证要点与目检结论 |
| --- | --- | --- | --- | --- |
| `live-home-320-light.png` | `/` | `320×640` | 浅色 | `scrollWidth=320 / clientWidth=320`，顶栏汉堡菜单、HelloPit 图标与登录按钮完整，无横向溢出。 |
| `live-home-390-light.png` | `/` | `390×844` | 浅色 | `scrollWidth=390 / clientWidth=390`，空态卡片、成长入口、社区简介与页脚清晰。 |
| `live-home-768-light.png` | `/` | `768×1024` | 浅色 | `scrollWidth=768 / clientWidth=768`，平板断点按钮与排序栏对齐整洁。 |
| `live-home-1024-light.png` | `/` | `1024×768` | 浅色 | `scrollWidth=1024 / clientWidth=1024`，分类标签条横向排列、双栏结构稳定。 |
| `live-home-1440-light.png` | `/` | `1440×900` | 浅色 | `scrollWidth=1440 / clientWidth=1440`，三栏布局清晰；排序栏实测 `clientHeight=45 / scrollHeight=45`（无 1px 纵向溢出）。 |
| `live-home-1920-light.png` | `/` | `1920×1080` | 浅色 | `scrollWidth=1920 / clientWidth=1920`，宽屏居中克制，留白均衡。 |
| `live-home-1440-dark.png` | `/` | `1440×900` | 深色 | 深色主题对比度、Logo 反白与边框层级清晰一致。 |
| `live-home-390-dark.png` | `/` | `390×844` | 深色 | 移动端深色主题无刺眼高对比块、按钮可读性良好。 |
| `live-works-1440.png` | `/works` | `1440×900` | 浅色 | 空作品广场主区仅渲染 1 处「浏览官方示例」入口（已去重）。 |
| `live-discover-1440.png` | `/discover` | `1440×900` | 浅色 | 发现页空态仅渲染 1 处「浏览官方示例」入口（已去重）。 |
| `live-samples-1440.png` | `/samples` | `1440×900` | 浅色 | 标题与说明为面向普通用户的「官方体验示例」文案，不含「本地功能体验与核验」等内部开发术语；四款受控模块与纸翼 v1.2/v1.3 切换按钮清晰。 |
