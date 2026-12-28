# 备份、隔离恢复演练与灾备对账手册

## 1. 目标指标（RPO / RTO）

- **建议 RPO**：15 分钟（900 秒）
- **建议 RTO**：2 小时（7200 秒）
- 每次隔离演练后将实测耗时写入恢复报告，按实际数据量与带宽修订目标值。

## 2. 备份策略

- **频率**：每日逻辑备份 + 定期物理基础备份 + 持续 WAL 归档；附件目录同步保存同时间点清单与版本化快照。
- **加密**：使用独立密钥（`BACKUP_ENCRYPTION_KEY` 32 字节 hex 或 `BACKUP_ENCRYPTION_PASSPHRASE`）执行 AES-256 加密，密钥与备份包**分离存储**，轮换前必须验证新旧密钥均可恢复。
- **保留**：异地加密保存 30 天（`RETENTION_DAYS=30`）。
- **排除项**：严禁将 `.env`、`.pem`、`.key` 等私钥或明文凭据纳入备份。

### 执行命令

- 容器/生产环境：
  ```sh
  BACKUP_DATABASE_URL=postgres://... UPLOAD_DIR=/data/uploads BACKUP_DIR=/data/backups ./ops/backup/backup.sh
  ```
- 跨平台/隔离演练环境：
  ```sh
  pnpm tsx ops/backup/backup.ts --db-url "$DATABASE_URL" --out ./data/backups --uploads ./data/uploads --mode logical_pg
  ```

## 3. 隔离恢复顺序（严禁覆盖唯一主库）

1. **断开外发**：停用 SMTP 投递、暂停抽奖开奖与发奖开关（`features.giveaways=false`）。
2. **冻结写入**：将目标入口切为维护态（返回 `503` + `Retry-After: 15`）。
3. **选定恢复点**：核对 `manifest.json` 与 `SHA256SUMS`，确认 `pg_restore --list`（或 JSON 校验）通过。
4. **新建隔离库与隔离附件目录**：绝对禁止对 `openforum` 主库直接 `pg_restore --clean`。
5. **真实恢复**：
   - 容器环境：`TARGET_DB_URL=postgres://.../openforum_restore_YYYYMMDD TARGET_UPLOADS_DIR=/data/uploads_restore ./ops/restore/restore.sh <backup_dir>`
   - 跨平台演练：`pnpm tsx ops/restore/restore.ts --backup-dir <dir> --target-db-url <url> --target-schema <isolated_schema> --target-uploads-dir <dir> --report restore-report.json`
6. **重放删除墓碑**：`pnpm replay-deletions`（确认 GDPR/注销删号记录不被备份回滚复活）。
7. **清空会话与待发任务**：清理 `user_sessions`，核查并清理过期 `mail_jobs` / 外部副作用 `outbox`。
8. **运行灾备对账与自动冻结**：
   ```sh
   pnpm reconcile --auto-freeze --snapshot-at <恢复点ISO时间> --external-issued-at <外部最后已发货/取码ISO时间>
   ```
   核验项目：
   - 双分录积分钱包：`SUM(entries.delta) = 0` 且钱包 `balance` 与流水一致；
   - 成长 XP 账本：`growth_accounts.xp` 与 `SUM(xp_entries.delta)` 一致、等级符合 `level_rules`；
   - 签到连续性：无重复 `(user_id, day)`，连续与累计实签一致；
   - 抽奖库存与发奖：奖品单位守恒、无重复有效持有人、无同场多次 committed 抽取；
   - **发奖前快照保护（X037 / Q068）**：若外部已发货/取码时间晚于恢复点，或对账存在任何不一致，系统自动将 `features.giveaways` 置为 `false`（必要时同时冻结 `features.checkin`）并写入审计，禁止自动重抽。
9. **重建搜索索引**：`pnpm reindex`。
10. **只读试访问与人工抽验**：检查核心页面、附件哈希抽样与账本报告，审批后方可解冻发奖与切流。

## 4. 恢复报告必记项

- 备份 ID、恢复开始/结束时间、总耗时、RPO/RTO 实测与目标差距
- 各表预期行数 vs 实际恢复行数
- 附件总文件数与 SHA-256 校验结果
- 对账结果（是否触发自动冻结、异常项明细）
- 预计数据损失窗口与人工复核签名
