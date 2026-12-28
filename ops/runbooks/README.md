# OpenForum 运维手册总索引（Runbooks）

本目录涵盖部署、初始化、第三方配置、备份恢复、受控升级回滚与故障降级演练的标准化操作流程（依据 `docs/14-operations.md`、`docs/17-growth.md`、`docs/18-giveaways.md`）。

## 手册清单

| 手册 | 适用场景 | 责任角色 |
| --- | --- | --- |
| [deploy-and-init.md](./deploy-and-init.md) | 本地/预发布部署、数据库迁移、所有者认领与引导凭据停用、在线升级与回滚 | 所有者 / 运维 |
| [third-party-config.md](./third-party-config.md) | SMTP、OAuth、Turnstile、S3 存储、Meilisearch 与升级器 Ed25519 公钥配置 | 所有者 |
| [backup-and-restore.md](./backup-and-restore.md) | 逻辑/物理备份、加密密钥分离轮换、隔离恢复演练、RPO/RTO 核验与发奖前快照自动冻结 | 所有者 / 运维 |
| [degradation-matrix.md](./degradation-matrix.md) | 搜索、Redis、SMTP、PG、对象存储与策略服务故障降级矩阵与演练步骤 | 值班 / 运维 |

## 核心安全红线

1. 禁止覆盖唯一主库 `openforum`，所有恢复操作必须在独立空库或隔离 schema 中演练。
2. 禁止将明文 `.env`、备份密钥、私钥、真实用户数据转储或带 PII 截图纳入仓库、镜像或备份包。
3. Web 容器严禁挂载 Docker socket；受控升级仅允许通过隔离内网 `updater` + Ed25519 离线验签 + HMAC-SHA256 防重放请求完成。
4. 恢复发奖前快照后，未经 `pnpm reconcile` 与人工核对外部已发货/已取码记录，严禁开启发奖或自动重抽。
