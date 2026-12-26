# 02 · 工程边界和运行时
单仓模块化单体。Web 负责 SSR、Route Handlers、表单和授权。worker 从相同构建产物独立启动，负责 outbox、邮件、投影、隐私与清理。PostgreSQL 16 为唯一业务事实源。Redis 7 用于限流、缓存、通知唤醒。Meilisearch 索引可重建。local 挂载卷或私有 S3 兼容桶可切换。updater 仅在独立运维网络启用。反代终止 TLS。运维与应用权限隔离。

## 工程地图
|边界|路径|责任|
|---|---|---|
|工程|package.json、pnpm-lock.yaml、tsconfig.json、eslint.config.mjs、next.config.ts、drizzle.config.ts|pnpm 固定 packageManager，strict，standalone，路径别名 @/* 到 src/*。CI 安装 frozen-lockfile|
|页面|src/app/(forum)、(auth)、(account)、(legal)、admin|RSC 获取 ViewModel，交互岛仅编辑、菜单、偏好、授权、复制等。禁止服务器自调本机 HTTP|
|入口|src/proxy.ts、src/app/api/**/route.ts|内容协商、请求 ID、参数校验、调用服务、映射结果。Next 动态 params/searchParams 按实际版本 await|
|核心|src/modules/{identity,community,moderation,mail,site,privacy,media,search,releases}|每域 schema.ts、policy.ts、service.ts、repository.ts、events.ts 和测试。跨域只调公开服务，禁止双写|
|共享|src/db/schema、drizzle/、src/lib、src/ui|Drizzle、node-postgres、Zod、jose、ioredis、Nodemailer、Shiki、markdown-it、服务端白名单消毒、Lucide、Tailwind v4。选型锁定后记录版本与许可证|
|异步|src/worker/main.ts、src/worker/jobs、src/cli|worker 单独构建并做容器启动测试，standalone 不自动带入 CLI。脚本 install、seed、reindex、reconcile、replay-deletions|
|运维|ops/、updater/、tests/{unit,integration,e2e,fixtures}|分开凭据、独立容器、健康检查与回滚演练|

## 一次写入
请求 ID → 同源与 CSRF → 校验长度和 Zod strict → 查实时身份、站点模式、对象与动作 → 用户/地址/目标限流 → 事务内重复关键授权、幂等、行锁、版本比对 → 业务 + 审计 + outbox 原子提交 → 返回对象与修订号 → 异步消费者。无权访问私有资源按 404；字段级 DTO 只投影所需数据。事务不跨 SMTP、第三方 HTTP 或对象上传。所有时间写 timestamptz UTC，展示按站点 IANA 时区，API ISO 8601；大整数 ID 以十进制字符串序列化。

用 typed command/result，由 Zod 推导 TS 类型。业务失败返回稳定错误码，不把 SQL、栈、令牌放进消息。适配器 Storage.put/get/delete、Mail.send、Search.upsert/delete/query、Identity.exchange/verify、Clock.now、Queue.enqueue，生产和绘制场景共契约。UI 槽位 header.after、home.sidebar、topic.afterBody、editor.beforeSubmit、footer.before；仅允许仓内静态注册，空槽不产生 DOM。Hook 按优先级再按唯一名称排序，业务写入后的非关键钩子走 outbox，异常隔离与超时，不能绕过权限或阻断主事务。
 
## 事件和一致性
每条 outbox 记录 event_id、kind、aggregate_id、version、occurred_at、最小 payload。批量 25 条 FOR UPDATE SKIP LOCKED 领取并写 lease_until，提交后执行，租约 90 秒并续租，过期可再领。unique(event_id,consumer) 去重，按对象版本读最新状态，旧事件不得覆盖删除。指数退避加抖动，超限进死信，后台重放需权限和原因。外部 SMTP 超时可能结果不明，见邮件手册。
 
|事件|消费端与最终状态|
|---|---|
|user.created、identity.changed、password.changed|欢迎/安全邮件，失效设备与身份缓存，欢迎只一次|
|topic.published、comment.published、content.changed、content.removed|重查可见性，更新搜索、sitemap、OG 失效、提及与订阅。计数和楼层在原事务|
|report.threshold、case.resolved、appeal.resolved|排队、冻结争议奖励、站内通知、可选公开摘要|
|settings.published、legal.published|站点版本、重签要求、品牌资源和导航刷新|
|privacy.requested、privacy.erased、release.finished|独立作业、删除墓碑、报告和审计|
 
可见性、身份、余额、验证码与收件偏好禁止只靠缓存判定。PG 断路时 readiness 失败，禁止写。Redis 故障转 PG 限频，不能安全限频则认证写入 503。搜索断路回 PG。SMTP 故障保留队列，邮件依赖流程显示延迟可重试。对象服务故障保留草稿。升级器故障不影响浏览。配置解析失败回上个通过校验的版本，安全限制取较严值。

## 增补领域
src/modules/{growth,checkins,tasks,rankings,giveaways,outbound} 分域。核心账本由 growth 独占，07 的管理员也不能直接改余额。worker 另跑成熟贡献、榜单、冻结与开奖、兑奖过期、隐私清理。通过 20 中的事件与主论坛同步，身份与可见性共用原服务。
