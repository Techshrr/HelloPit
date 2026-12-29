# RC.3.13 认证、邮件、法律与品牌系统报告

- 基线提交：`261d9c615960435a03e81cb631288d3709d10696`（分支 `fix/rc22-ci-brand`）
- 负责范围：Wave A Worker 3（认证 UI/安全、邮件模板与预览、法律文档、品牌链路只读审查）
- 红线遵守：`legal/operator.json` 未修改（保持 22 项全 `null`）；未删除既有 E2E 选择器；未执行 `git commit`/`git push`。

---

## 一、认证系统统一与 RC.3.9 #1 安全修复

### 1. 统一认证布局壳 `src/ui/auth/AuthShell.tsx`
- 复用全站 `SiteBrand`（支持实时站名排字、深浅色 Logo 与无图几何标优雅回退），顶部提供清晰「返回社区 / 返回登录」入口。
- 统一采用 `.of-panel` 1px 细边框面板、`440px` 最大宽度、移动端 `320px / 390px` 安全内边距与零横滚。
- 统一修复此前认证页混用未定义 CSS 变量（`--color-border`、`--color-surface-2`、`--color-text`、`--color-text-muted`、`--color-danger-line`、`--color-warning-line`、`--radius-card`）导致的边框、底色、告警色与圆角失效问题，全部收敛至 `src/app/globals.css` 真实语义令牌。
- 底部附带简洁的法律与帮助导航（服务条款 / 隐私政策 / 社区准则 / 关于）。

### 2. 敏感令牌默认隐藏（RC.3.9 #1 重点修复）
- `src/app/reset-password/ResetPasswordClient.tsx`：
  - 从 `#token=` 读取后立即 `history.replaceState` 清除地址栏 hash，**绝不再用 `type="text"` 明文渲染令牌**。
  - 自动读取到令牌时默认显示受保护状态条（「已从安全链接自动读取重置令牌，已隐藏保护」+「改用手动输入」切换按钮）。
  - 手动输入或无 hash 时渲染 `id="reset-token"` 且默认 `type="password"` 的输入框，配合「显示/隐藏」切换按钮。
  - `#reset-password` 与 `#reset-confirm` 补充显示/隐藏切换；100% 兼容既有 E2E。
- `src/app/verify-email/VerifyEmailClient.tsx`：
  - 同步实现相同的自动捕获保护状态条与手动 `type="password"` 掩码输入切换。

### 3. 全套认证页面覆盖清单（10/10）
1. `/login`（`LoginClient` 复用 `OAuthButtons` + `GoogleOneTap` 降级提示 + `TurnstileWidget`）
2. `/register`（`RegisterClient` 复用 `OAuthButtons` + 开放/混合/邀请/关闭模式横幅）
3. `/verify-email`（令牌默认隐藏、GET 不核销、待补充邮箱流程）
4. `/forgot-password`（防枚举文案与 `TurnstileWidget`）
5. `/reset-password`（令牌默认隐藏保护、密码显隐切换）
6. `/auth/challenge`（`role="tablist"` 分段切换 6 位 TOTP 与 10 位单次恢复码、撤销旧设备警示）
7. `/auth/link`（清晰说明绝不仅凭同邮箱自动合并账号、掩码邮箱与有效期二次确认）
8. `/complete-signup`（已验证邮箱状态、GitHub 老号豁免提示、条款与隐私勾选）
9. `/waitlist`（申请理由实时字数计数与成功态）
10. `/invite/[code]`（GET 只读预览、自动清理地址栏、完成注册才正式核销）

### 4. 第三方登录与 Google One Tap 状态规范
- `src/ui/auth/OAuthButtons.tsx`：使用标准 Google 四色 G 标与 GitHub `currentColor` 标（明暗模式高对比度）；覆盖启用、未启用可选回退提示（`showUnavailableFallback`）、独立 loading 与 15s 超时解除、取消授权/错误降级回邮箱登录。
- `src/ui/auth/GoogleOneTap.tsx`：仅在未登录、开启 One Tap 且存在 `clientId` 时加载 GIS；严禁传已弃用 `use_fedcm_for_prompt`；增加 `prompt(notification)` 状态回调支持低干扰降级；无凭据绝不伪造成功登录。

---

## 二、41 封邮件模板升级与可视化预览器

- `mail/layout.html`：
  - 严格遵守 `src/modules/mail/render.ts` 安全拦截与 `m2-mail.test.ts`：**零 `<img>`、零 `<script>`、零外链字体**。
  - 新增隐藏 `preheader` 摘要、动态品牌首字几何标 + 站名、清晰标题与正文排版层级（`white-space: pre-line`）、高对比 CTA 按钮、安全提示条、防超长断行备用链接块、页脚与退订/通知偏好入口。
  - 支持 `color-scheme: light dark` + `@media (prefers-color-scheme: dark)` 暗色模式与 `max-width: 600px` 移动端适配。
- `mail/layout.txt`：同步升级为分隔线清晰的纯文本结构与安全提示。
- `src/modules/mail/render.ts`：新增顶层辅助函数 `deriveBrandInitial`、`buildPreheader`、`buildSecurityNote`，全部走单遍转义替换，100% 兼容既有接口与安全断言。
- `mail/catalog.json`：已逐条审校 41 个模板，无硬编码特定品牌，必填变量与路径契约保持 100% 不变。
- `scripts/generate-mail-previews.ts`：支持生成全部 41 封 HTML/TXT 预览及交互式 `index.html`（分类筛选、关键词搜索、HTML/TXT 切换、桌面 640px / 手机 375px 宽度切换），并支持可选 `--send-mailpit=<url>` 实投至本地隔离 Mailpit。

---

## 三、中英文法律文档审校完善

- 已逐份审校 `legal/zh-CN/{terms,privacy,cookies,guidelines,disclaimer,dmca,about}.md` 与 `legal/en/*.md`（共 14 份）。
- `legal/operator.json` **完全未改动**，保持 22 项全部 `null`。
- 补充对齐 OpenForum v1.2 实际安全与隐私行为：
  - `terms.md`（中/英）：明确「绝不凭相同邮箱自动合并不同登录方式的账号，须先登录原账号主动确认绑定」。
  - `privacy.md`（中/英）：明确「不自动合并账号规则」以及「一次性数据导出文件保留 24 小时且须重新验证身份下载」。
  - `disclaimer.md`（中/英）：明确「离站确认页执行地址形式校验与风险拦截，不建立个人点击历史」。

---

## 四、全站动态品牌替换链路只读审查矩阵

| 链路 / 位置 | 对应文件 | 是否动态读取站点配置 | 硬编码特定品牌情况 | 审查结论 / 后续建议 |
| --- | --- | --- | --- | --- |
| 顶栏/页脚品牌标 | `src/ui/brand/SiteBrand.tsx`、`src/ui/layout/SiteFooter.tsx` | 是（`name`/`shortName`/`logoUrl`/`darkLogoUrl`/`iconUrl`/`brandVersion`） | 仅空值兜底 `"OpenForum"` | **通过**；支持无图回退、深色 Logo 与 40 字安全截断 |
| 深色 Logo 回退 | `src/ui/brand/SiteBrand.tsx` | 是（无专用 `darkLogoUrl` 时深色模式回退文字+几何标） | 无 | **通过** |
| 网页标题与 Favicon | `src/app/layout.tsx`（`generateMetadata`） | 是（`title.default/template`、`description`、`applicationName`、自定义 `iconId` 附 `?v=N`） | 无 | **通过** |
| 默认 OG 图 | `src/app/layout.tsx`、`src/app/api/og/topic/[id]/route.ts` | 部分动态（主题 OG 动态传入 `siteName`；全站默认 OG 在上传 `ogId` 时生效） | 无 | **建议**：未上传自定义 `ogId` 时可补一份动态默认 OG 兜底路由 |
| Web App Manifest | `src/app/site.webmanifest/route.ts` | 部分动态（`name`/`short_name`/`description`/`lang` 动态） | 无；但 `icons` 固定指向 `/icon-192.png`、`/icon-512.png` | **建议**：上传自定义 `brand.iconId` 时可同步切换 `icons[].src` 至 `/api/uploads/{iconId}?v=N` |
| SEO（RSS / llms.txt） | `src/app/feed.xml/route.ts`、`src/app/llms.txt/route.ts` | 是（实时读取 `siteSec.values.name` 与 `description`） | 无 | **通过** |
| SEO（robots / sitemap） | `src/app/robots.txt/route.ts`、`src/app/sitemap.xml/route.ts` | 是（读取 `site.public` 与 `seo` 设置） | 无 | **通过** |
| 邮件（41 封模板） | `mail/layout.{html,txt}`、`mail/catalog.json`、`src/modules/mail/queue.ts` | 是（调用方透传 `siteName`、`contactEmail`、`appUrl`） | 无 | **通过**；零 `<img>` 跟踪像素，安全转义 |
| 登录/注册等 10 个认证页 | `src/ui/auth/AuthShell.tsx` + `src/app/{login,register,...}/page.tsx` | 是（全部接入 `getPublicSiteBrand()`） | 无 | **通过**（本次已统一） |
| 管理后台 | `src/app/admin/layout.tsx` | 是（读取 `getPublicSiteBrand()` 传给 `AppFrame`） | 无 | **通过** |
| 404 / 维护页 | `src/app/not-found.tsx`、`src/app/maintenance/page.tsx` | 是（渲染 `SiteBrand` 与 `brand.name`） | 无 | **通过** |
| 全局错误边界 | `src/app/error.tsx` | 否（Client Component 未接收 `brand`） | 无 | **建议**：后续可通过根布局上下文或轻量兜底展示站点信息 |
| 法律文档 | `legal/zh-CN/*.md`、`legal/en/*.md` | 是（通过 `{{siteName}}`、`{{operator}}` 等 22 项占位符动态渲染） | 无 | **通过**；`operator.json` 保持全 `null` |
| 本地存储键名与导出文件名 | `src/ui/appearance/preferences.ts`、`src/ui/privacy/PrivacyConfirmClient.tsx` | 内部键名 `openforum_appearance`、导出前缀 `openforum-export-` | 仅技术标识符 | **可接受**；不面向普通访客品牌露出（导出文件名后续可按需改用 `brand.shortName`） |

---

## 五、自测命令与结果

- `pnpm vitest run tests/unit/m2-mail.test.ts tests/unit/m2-legal.test.ts`：**通过**（2 个测试文件、15 条用例全部通过，exit 0）。
- `pnpm exec eslint src/ui/auth src/app/login src/app/register src/app/verify-email src/app/forgot-password src/app/reset-password src/app/auth src/app/complete-signup src/app/waitlist src/app/invite src/modules/mail/render.ts scripts/generate-mail-previews.ts`：**通过**（0 error，0 warning，exit 0）。
- `npx tsx scripts/generate-mail-previews.ts --out=artifacts/rc3-polished/mail-preview`：**通过**（41/41 封 HTML/TXT 渲染无误，生成交互式 `index.html` 与 `manifest.json`，exit 0）。
- `pnpm typecheck`：**通过**（修正 `AuthShell.tsx` 引用 `SiteBrandViewModel` 后全仓 `tsc --noEmit` 0 error，exit 0）。
- `pnpm exec eslint src/ui/auth/AuthShell.tsx`：**通过**（0 error，0 warning，exit 0）。
- `legal/operator.json` 核验：未修改，保持 22 项全部 `null`。

