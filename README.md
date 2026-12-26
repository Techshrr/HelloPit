# OpenForum 1.2 · 通用论坛开发交付包
2026-12-26 ｜ 简体中文 ｜ 从新目录开始 ｜ 文档与参考素材，未实现论坛

**整包使用，无需安装任何旧版或叠加补丁。** 本版增加版主、楼主、四种抽奖参与方式和回避规则。先看 21–23，再按任务顺序实施。新增功能已编入 M1 数据层、M4 会员功能、M5 运营与 M6 公开输出。初始进度为零。官方和会员抽奖均须实现，真实活动按站点条件开启。

## 使用顺序
1. 将本包完整解压到一个新目录。用 Antigravity 打开包含本文件的 OpenForum 目录，直接粘贴 [START-HERE.md](START-HERE.md) 的第一段指令。工程文件与 README 同级，保留这些规范。若已有同名项目，只在新目录开始。
2. 想先看效果，双击 [界面参考](design/preview.html) 切换 24 个场景。顶部可横向滚动，第 17–19 项为外链，第 20–24 项为楼主、版主与评论抽奖。也可直接打开 [外链界面](design/outbound.html)。月亮切明暗，站点设置可以试改站名。[邮件预览](mail/preview.html) 点击各行查看。两者均为离线样稿，无登录、提交或发信功能。页面示例只说明排版，完整状态和行为以文档为准。
3. 反重力按 [TASKS.md](TASKS.md) 完成 M0–M8。真实第三方凭据与运营主体不影响本地开工。所有外部集成默认关闭，逐个验证后再启用。未明确授权不部署生产或公开仓库。
 
## 开发索引
|要解决的问题|权威文件|
|---|---|
|开工、保护旧项目、如何续跑|[启动指令](START-HERE.md)、[执行规则](AGENTS.md)、[进度](STATUS.md)|
|本次新增|[版主和楼主](docs/21-roles.md)、[四种抽奖方式](docs/22-comment-giveaway.md)、[角色与报名契约](docs/23-role-contracts.md)、[专项测试](qa/roles-draw.csv)|
|成长和运营|[经验与等级、签到、任务、排行榜](docs/17-growth.md)、[免费抽奖与履约](docs/18-giveaways.md)|
|外链与新增契约|[跳转页与域名规则](docs/19-outbound.md)、[表约束和接口](docs/20-contracts.md)、[专项验收](qa/extended.csv)、[外链判定样例](qa/outbound-cases.json)|
|产品边界和 Gemini 修订|[产品](PRODUCT.md)、[差异说明](docs/01-review.md)、[66 项映射](qa/legacy-map.csv)|
|组件、排版、主题和图标|[设计规范](DESIGN.md)、[CSS 变量](design/tokens.css)、[图标授权](assets/LUCIDE-LICENSE.txt)|
|工程、数据和接口|[架构](docs/02-architecture.md)、[数据约束](docs/12-data.md)、[HTTP](docs/13-http.md)、[OpenAPI](contracts/openapi.json)、[接口表](contracts/endpoints.csv)、[字段表](contracts/data-dictionary.csv)、[默认配置](contracts/settings.json)|
|认证及邀请|[账号与 One Tap](docs/03-auth.md)、[注册事务](docs/04-onboarding.md)|
|前后台与治理|[社区功能](docs/05-community.md)、[前台](docs/06-pages.md)、[后台](docs/07-admin.md)、[治理](docs/08-moderation.md)|
|内容、搜索与收录|[媒体和检索](docs/09-media-search.md)|
|邮件|[交付约定](docs/10-mail.md)、[41 个场景](mail/catalog.json)、[HTML](mail/layout.html)、[纯文本](mail/layout.txt)|
|法律、隐私和资料填写|[隐私工程](docs/11-privacy.md)、[主体变量](legal/operator.json)、[中文模板](legal/zh-CN/terms.md)、[英文模板](legal/en/terms.md)|
|上线和运营|[部署与恢复](docs/14-operations.md)、[环境配置清单](ops/env.example)、[一手资料](docs/15-references.md)、[联调样例](docs/16-implementation-notes.md)|
|验收和记录|[验收指南](qa/README.md)、[工作包验收表](qa/cases.csv)、[真实集成](qa/provider-matrix.csv)、[交付检查](qa/package-check.md)|

用户确定了可更名通用论坛。默认每套部署一个站点。保留原方案的 Next.js、TypeScript、Tailwind、PostgreSQL、Drizzle、Redis、Meilisearch、SMTP 和受控升级，补独立 worker。技术版本、默认文案、阈值与管理权限按此版起步，可据实际需求通过决策记录变更。
 
history 保存两份原始材料，含旧机器路径和历史完成声明。仅供私下比对，禁止发布、执行或当成已完成。SHA256SUMS 校验初始分发内容，开发后的进度变更会改变校验值。
