# OpenForum v1.2 RC.4 · 测试服务器日常运维、备份与回滚手册（脱敏）

- **部署目录**：`/opt/hellopit-docker`
- **Compose 项目名**：`hellopit-staging`
- **受保护运维区**：`/etc/openforum-staging`（`chmod 700`，含 `.key` 与私密凭据说明，**不进 Git**）
- **备份目录（RC.4.1 更新）**：`/var/lib/docker/volumes/hellopit-staging_backups_data/_data`（`chmod 711 root:root`；子目录 `config-snapshots` 与 `openforum-backup-*` 均 `chmod 700 root:root`、密文文件 `chmod 600`；仅脱敏 `status.json` 为 `644` 供只读挂载的 `web` 容器 uid 1001 读取，历史 `/var/backups/openforum` 旧快照保留不删）
- **工具镜像**：`openforum-tools:rc41`
- **反向代理配置**：`/etc/caddy/Caddyfile`

---

## 一、常用运维命令（在服务器 `/opt/hellopit-docker` 执行）

### 查看容器状态与实时健康
```bash
docker compose -p hellopit-staging --profile dev --profile app --profile updater ps
docker stats --no-stream
curl -fsS https://www.hellopit.com/api/healthz
curl -fsS https://www.hellopit.com/api/readyz
```

### 平滑重启应用或查看日志
```bash
# 重启 web 与 worker（不中断数据库/缓存/搜索）
docker compose -p hellopit-staging --profile dev --profile app --profile updater restart web worker

# 查看日志（Docker json-file 已限制单文件 10m × 3 份）
docker compose -p hellopit-staging --profile app logs --tail=100 web worker
sudo journalctl -u caddy -n 100 --no-pager
```

### 维护 Caddy 反向代理与证书检查
```bash
# 校验配置务必以 caddy 用户运行，防止新建 root 属主日志文件阻塞重载
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy

# 检查证书有效期
echo | openssl s_client -servername www.hellopit.com -connect www.hellopit.com:443 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates
```

### 重建 Meilisearch 索引 / 执行对账
```bash
docker run --rm --network hellopit-staging_app_net \
  --env-file /opt/hellopit-docker/.env \
  -e DATABASE_URL="postgresql://openforum_app:<app_pw>@postgres:5432/openforum" \
  -e MEILISEARCH_URL="http://meilisearch:7700" \
  openforum-tools:rc4 pnpm reindex
```
（注：`.env` 中 `BOOTSTRAP_FROM` 含空格及尖括号，运维脚本应使用安全 `grep/cut` 读取单个键值，勿直接 `source .env`。）

---

## 二、加密备份与健康检查策略（RC.4.1 更新，适配 2C8G30GB）

- **定时任务**：`/etc/cron.d/openforum-staging-backup`
  - 每 6 小时执行加密备份：`0 */6 * * * root /usr/local/sbin/openforum-staging-backup.sh`（`BACKUP_SCHEDULE_INTERVAL_SECONDS=21600`）
  - 每小时执行健康巡检：`15 * * * * root /usr/local/sbin/openforum-staging-backup-healthcheck.sh`（存在 critical 告警时返回 **exit 2**，写入 `/var/log/openforum-backup-health.log`）
- **备份与巡检脚本**：`/usr/local/sbin/openforum-staging-backup.sh`、`/usr/local/sbin/openforum-staging-backup-healthcheck.sh`（均 `chmod 700`）
- **日志与轮转**：`/var/log/openforum-backup.log`、`/var/log/openforum-backup-health.log`，由 `/etc/logrotate.d/openforum-staging` 管理
- **加密方式与最小权限隔离**：
  - 数据库与附件：`AES-256-GCM`（`ops/backup/backup.ts`，密钥位于 `/etc/openforum-staging/backup.key` `chmod 600`）
  - 配置文件快照（**全部 7 项部署必需配置**：`.env`、`compose.override.yml`、`legal/operator.json`、`Caddyfile`、`cron.d`、`logrotate.d`、`openforum-staging-backup.sh`）：`OpenSSL AES-256-CBC + PBKDF2`（存至 `config-snapshots/` 并附 `snapshot-manifest.json`）
  - 卷目录属主 `root:root` (`711`)、快照子目录 `700`、密文文件 `600`；`web` 容器仅能读取脱敏 `status.json`（`644`），无法列目录或读取快照密文。
- **RPO / RTO 准确口径**：
  - 未启用持续 WAL 归档（`walArchivingEnabled=false`），实际可保证 RPO = 计划备份间隔 **`21600s`（6 小时）**，超出 900s（15 分钟）目标；单次备份后立即恢复的 `backupAgeSeconds` 仅代表样本新鲜度，绝不可作为持续 15 分钟 RPO 达标证据。
  - `restoreScriptDurationSeconds` 仅代表恢复脚本程序耗时，不包含停服、拉取备份/离线密钥、重放删除墓碑、清空会话/队列、对账、重建索引与切流。
  - 异机备份当前未配置（`remoteOffsite.status="pending_unconfigured"`），严禁把本机目录冒充异机备份。
- **磁盘空间与保留策略**：
  - 默认保留最近 **7 天**备份；
  - 若 `/` 使用率达到 **≥ 80%**，自动裁剪仅保留最新 **3 份**备份，防止 30 GB 系统盘写满。
- **手动触发一次备份与健康巡检**：
  ```bash
  sudo /usr/local/sbin/openforum-staging-backup.sh
  sudo /usr/local/sbin/openforum-staging-backup-healthcheck.sh
  sudo tail -n 30 /var/log/openforum-backup.log
  ```

---

## 三、独立隔离库恢复演练流程（严禁直接覆盖主库）

> 恢复工具内置 `ensureSafeTarget` 护栏，严禁直接指向 `openforum` 主库 `public` schema。

1. 在 PostgreSQL 中新建临时演练库（例如 `openforum_restore_drill`）和临时附件目录（`/tmp/openforum-restore-drill-uploads`）。
2. 加载 `/etc/openforum-staging/backup.key` 作为 `BACKUP_ENCRYPTION_KEY`，通过 `openforum-tools:rc4` 运行 `ops/restore/restore.ts`：
   - 指定 `--backup-dir <目标备份目录>`
   - 指定 `--target-db-url postgresql://postgres:<pw>@postgres:5432/openforum_restore_drill`
   - 指定 `--target-schema public`
   - 指定 `--target-uploads-dir /tmp/openforum-restore-drill-uploads`
3. 核验报告字段：`checksumVerified: true`、`allTableCountsMatched: true`、`attachmentChecks.mismatchedFiles` 为空，并记录实测 RPO/RTO。
4. 如需解密配置快照校验：
   ```bash
   openssl enc -d -aes-256-cbc -pbkdf2 \
     -pass file:/etc/openforum-staging/backup.key \
     -in /var/backups/openforum/config-snapshots/<file>.tar.gz.enc | tar -tzf -
   ```
5. 演练结束后删除临时库 `openforum_restore_drill` 与 `/tmp/openforum-restore-drill-uploads`。

---

## 四、版本升级与回滚方案

1. **升级前准备**：
   - 先手动执行 `/usr/local/sbin/openforum-staging-backup.sh` 留存最新加密快照；
   - 记录当前运行镜像 ID 与 Git Commit SHA（如 `80b86cac531e50d3df2febdb5fcb783b9e9d1597`）；
   - 检查 `df -h /` 可用空间 ≥ 6 GB（2C8G30GB 机型务必串行构建镜像）。
2. **手动升级步骤**（当前 Updater 默认 `disabled`）：
   - `git fetch origin && git checkout <new-ci-green-sha>`
   - 串行构建：`openforum-tools` → `web` → `worker` → `updater` → `docker builder prune -f`
   - 如含新迁移，先用 `openforum_migrator` 执行 `pnpm db:migrate` 并跑 `bootstrap-ci-db.sh --verify-post-migrate`
   - `docker compose -p hellopit-staging --profile dev --profile app --profile updater up -d`
   - 核验 `/api/healthz` 与 `/api/readyz` HTTP 200。
3. **回滚步骤**：
   - 切回上一已验证 Git Commit SHA 与镜像（若本次升级包含不可逆 DDL，改按隔离恢复流程切流，禁止强行回退）；
   - 重启 `web` / `worker` → 核验 `/api/readyz` → 核对 `outbox` 与 `mail_jobs` 队列状态无重复副作用。

---

## 五、资源告警与磁盘维护红线

- **严禁**随意执行全局 `docker system prune -a --volumes`（避免误删持久卷或运行镜像）。
- 仅在构建新镜像后允许执行 `docker builder prune -f` 释放悬空构建缓存。
- 重点关注阈值：`df -h /` 使用率 > 80%、`free -h` 可用内存 < 1 GB、最近备份间隔 > 9 小时（`21600s × 1.5 = 32400s`，健康检查返回 `exit 2`）、`/api/readyz` 返回非 200 或 5xx 比率 > 1%。

---

## 六、公开运营前必做检查清单（当前测试环境未执行）

1. 在服务器 `/opt/hellopit-docker/legal/operator.json` 填写并签署真实运营主体信息（重启 `web`/`worker` 刷新只读挂载，不提交公共 Git）。
2. 在管理后台 `/admin/legal` 审阅并正式发布必选条款（`terms` / `privacy` / `guidelines` 等）——否则新用户注册 `/complete-signup` 会因无已发布必选条款被合规拦截。
3. 接入真实 SMTP 服务（替换本机隔离 Mailpit）、配置 SPF/DKIM/DMARC，并完成实收验证。
4. 视需要接入 Google OAuth / One Tap、GitHub OAuth、Turnstile、Cloudflare R2 私有桶，并按需停用 `mailpit` 容器。
5. 由站长本人接管或重新认领正式管理员账号、绑定个人 MFA 并离线保管 10 枚恢复码。
6. 确认全部合规与验收无误后，再移除 Caddy `X-Robots-Tag: noindex, nofollow` 并在后台开启 `site.public=true`。
