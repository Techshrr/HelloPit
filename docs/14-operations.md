# 14 · 运行、恢复、升级
### 基线
M0 生成根目录 compose.yaml、Dockerfile、.env.example 和脚本。web、worker、postgres、redis、meilisearch 为标准拓扑，单次 migrate 与 seed 独立，dev 增加 Mailpit，updater 受 profile 控制。全程仅本地或授权预发布。生产部署、真实发信、改 DNS、数据迁移、云付费、对外推送另获明确授权。镜像固定 digest，多阶段非 root，Web 无 Docker socket，数据库和缓存无公网映射。卷 pg_data、uploads、redis_data、meili_data 和独立加密备份。只信任明确代理地址，拒伪造转发头与未知 Host。
 
### 开发约定（待 M0 实现的命令）
```sh
pnpm install --frozen-lockfile
docker compose --profile dev up -d postgres redis meilisearch mailpit
pnpm db:migrate
pnpm db:seed
pnpm db:seed
pnpm site:claim
pnpm dev
```
另开 worker 用 `pnpm worker:dev`。首轮没有锁文件先通过固定 pnpm 生成，审查后锁定。CI 独立库跑 typecheck、lint、test、test:integration、build、test:e2e、docker compose config --quiet、compose build、健康与恢复；不要在日志输出展开的 secret。正式初始化需先有可用 bootstrap SMTP，在 owner 完成认领后停用引导凭据。不得使用 db:seed 重置现有库。换域先配置新 DNS/TLS、可信 Host、OAuth 回调与邮件链接，预发布测试，维护期修改 APP_URL、撤销旧会话和待完成挑战、更新 canonical、sitemap、manifest 与缓存，旧域仅对公开 GET 安全转发，保留撤回窗口。
 
### 监控和响应
结构化日志仅 requestId、动作、耗时、状态、错误类别，过滤 query、Cookie、令牌、邮件正文和连接串。/api/healthz 仅进程，/api/readyz 内网测试 PG 与版本。5 分钟内 5xx>1%、P95 读>800 ms 持续 10 分钟、队列最老>5 分钟、备份>26 小时、磁盘>80%、连续身份供应商失败均告警。突发故障先降外部依赖和写入、留时间线和证据，确认泄露范围、轮换受影响凭据、依法通知并复盘。SMTP 故障使用独立告警通道。日志禁止验证码、原文 IP 长期留存。
 
### 备份与恢复
建议目标 RPO 15 分钟、RTO 2 小时，按真实恢复演练修订。每日逻辑备份及定期物理基础备份 + 持续 WAL 归档，私有附件版本化并记录相同时点清单。加密异地保存 30 天，密钥分离且轮换前确认可恢复。不可将明文 .env 打包。每月隔离恢复演练，检验摘要与 pg_restore --list 后必须真实恢复。记录开始/结束、行数、约束、附件抽样、损失窗口。
 
恢复顺序为断外发、冻结写、选恢复点、创建新库/新桶、恢复基础备份并回放 WAL 到目标或恢复逻辑快照、校正对象、重放删除墓碑和撤销、清空会话及待发任务、重建索引、核对账本与楼层、只读试访问、审批后切流。禁止覆盖唯一原库。备份不含恢复点后的写入，回退镜像不能自动还原数据库。
 
### 在线升级
1. 所有者近期二步，核对目标版本、变更说明与恢复能力。web 经内网发给 updater 的请求只含 releaseId 和 jobId。固定路由 POST /internal/check、/internal/apply、/internal/rollback、GET /internal/stream/{jobId}。签名串按换行连接方法、规范路径、时间戳、nonce、body SHA256；HMAC-SHA256 标准库校验、时间差 ≤60 秒、nonce 原子占用至少 180 秒，所有方法鉴权。拒任意 URL、tag、命令与挂载。
2. updater 隔离管理网，默认禁用。使用受限宿主代理只操作固定项目与已核准镜像 digest。禁止通用 Docker API、宿主路径写入和明文备份密钥。清单含 version、minimumFrom、sequence、issuedAt、expiresAt、imageDigest、migrationMode、notes、keyId。离线 Ed25519 签原始清单字节，受信公钥验签、校验时效、兼容、白名单、摘要、防降级。回滚只到历史已验证且兼容的 digest。
3. 全局互斥和持久作业。preflight → snapshot → pull → maintenance → expand → candidate → probe → switch → completed。先核磁盘预计需求加 30% 余量、PG 锁、备份可恢复、worker 兼容。维护阻断写、排空队列、记录最后恢复点。新旧版本可并存才做增量迁移。候选实例 60 秒内连续三次 readiness 成功并通过首页、登录页、读库和对象抽验才切。维护返回 503 + Retry-After 15，仅运维受权入口和健康探针例外。
4. 失败保留旧流量，必要时回切旧 web 与 worker。只在旧版健康且数据库兼容后解除维护。否则 failed_manual，保留证据并按独立恢复流程处理。拒绝包含破坏性 DDL 的在线包。升级器重启据阶段幂等恢复。SSE 只展示 stage、percent、脱敏消息，按 Last-Event-ID 重连，断线不影响任务、结果与报告。

## 增补作业
每分钟校验活动到期和库存异常，每 15 分钟刷新榜单，每日核对奖励和实物资料清理。开奖延迟超过 5 分钟、同场有多次已提交抽取、同奖品多个有效持有人、XP 账实不符或拦截策略加载失败立即告警。恢复实例先断开发奖和发信；比对开奖收据、数字码和物流记录后再恢复作业，禁止自动重抽。活动与跳转站点配置需在生产前复核。
