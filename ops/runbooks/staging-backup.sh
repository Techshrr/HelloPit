#!/usr/bin/env bash
# OpenForum v1.2 RC.4.1 测试服务器加密备份模板（适配 2C8G30GB）
# 建议安装路径: /usr/local/sbin/openforum-staging-backup.sh (chmod 700)
# 建议 Cron 频率: 每 6 小时一次 (0 */6 * * * root /usr/local/sbin/openforum-staging-backup.sh)
# 严禁在脚本中硬编码真实密码、私钥或将 .env 直接 source。
set -euo pipefail

DEPLOY_DIR="${DEPLOY_DIR:-/opt/hellopit-docker}"
COMPOSE_PROJECT="${COMPOSE_PROJECT:-hellopit-staging}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/openforum}"
BACKUP_KEY_FILE="${BACKUP_KEY_FILE:-/etc/openforum-staging/backup.key}"
BACKUP_STATUS_FILE="${BACKUP_STATUS_FILE:-${BACKUP_DIR}/status.json}"
BACKUP_MODE="${BACKUP_MODE:-logical_pg}"
SCHEDULE_INTERVAL_SECONDS="${BACKUP_SCHEDULE_INTERVAL_SECONDS:-21600}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-7}"
WAL_ARCHIVING_ENABLED="${BACKUP_WAL_ARCHIVING_ENABLED:-false}"
TOOLS_IMAGE="${TOOLS_IMAGE:-openforum-tools:rc4}"
DB_NETWORK="${DB_NETWORK:-${COMPOSE_PROJECT}_app_net}"
UPLOADS_VOLUME="${UPLOADS_VOLUME:-${COMPOSE_PROJECT}_uploads_data}"
LOG_FILE="${BACKUP_LOG_FILE:-/var/log/openforum-backup.log}"
DISK_HIGH_WATERMARK="${DISK_HIGH_WATERMARK:-80}"
KEEP_ON_HIGH_DISK="${KEEP_ON_HIGH_DISK:-3}"
FAIL_ON_OFFSITE_ERROR="${BACKUP_FAIL_ON_OFFSITE_ERROR:-1}"

# 可选异机同步目标（仅接受远程协议 s3://、rclone:、sftp://、rsync://、remote:）
REMOTE_TARGET="${BACKUP_REMOTE_S3_URI:-${RCLONE_REMOTE:-${BACKUP_REMOTE_TARGET:-}}}"

CONFIG_SNAPSHOT_DIR="${BACKUP_DIR}/config-snapshots"
STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
SCRIPT_START_EPOCH="$(date +%s)"
WORK_DIR=""
FAILED_HANDLED=0

log() {
  local level="$1"
  shift
  local ts
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  local line="[${ts}] [${level}] $*"
  echo "${line}"
  if [[ -n "${LOG_FILE}" ]]; then
    mkdir -p "$(dirname "${LOG_FILE}")" 2>/dev/null || true
    echo "${line}" >> "${LOG_FILE}" 2>/dev/null || true
  fi
}

# 安全读取单个 .env 键值（禁止直接 source .env）
read_env_var() {
  local key="$1"
  local file="$2"
  if [[ ! -f "${file}" ]]; then
    echo ""
    return 0
  fi
  grep -E "^${key}=" "${file}" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//" || true
}

get_disk_used_percent() {
  local target="$1"
  df -P "${target}" 2>/dev/null | awk 'NR==2 {gsub(/%/,"",$5); print $5}' || echo ""
}

# 原子更新 status.json（依赖 python3 或 node；保留上一次 lastSuccessAt / lastBackupId）
write_status_failed() {
  local err_msg="$1"
  local status_dir
  status_dir="$(dirname "${BACKUP_STATUS_FILE}")"
  mkdir -p "${status_dir}" 2>/dev/null || true
  local disk_pct
  disk_pct="$(get_disk_used_percent "${BACKUP_DIR}")"

  if command -v python3 >/dev/null 2>&1; then
    STATUS_FILE="${BACKUP_STATUS_FILE}" \
    ERR_MSG="${err_msg}" \
    SCHED_SEC="${SCHEDULE_INTERVAL_SECONDS}" \
    WAL_ON="${WAL_ARCHIVING_ENABLED}" \
    DISK_PCT="${disk_pct}" \
    REMOTE_TGT="${REMOTE_TARGET}" \
    START_EPOCH="${SCRIPT_START_EPOCH}" \
    python3 - <<'PY'
import datetime, json, os, re, tempfile

status_file = os.environ["STATUS_FILE"]
err_msg = os.environ.get("ERR_MSG", "backup failed")
err_msg = re.sub(r"postgres(?:ql)?://\S+", "[REDACTED_DSN]", err_msg, flags=re.I)
err_msg = re.sub(r"(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+", r"\1=[REDACTED]", err_msg, flags=re.I)[:300]

prev = {}
if os.path.exists(status_file):
    try:
        with open(status_file, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                prev = data
    except Exception:
        prev = {}

# 若本次运行期间 backup.ts 已写入更具体的失败原因，保留该脱敏错误
start_epoch = float(os.environ.get("START_EPOCH", "0") or 0)
prev_attempt = prev.get("lastAttemptAt")
if prev.get("lastStatus") == "failed" and isinstance(prev_attempt, str) and prev.get("lastError"):
    try:
        dt = datetime.datetime.fromisoformat(prev_attempt.replace("Z", "+00:00"))
        if dt.timestamp() >= start_epoch:
            err_msg = str(prev["lastError"])[:300]
    except Exception:
        pass

sched_raw = os.environ.get("SCHED_SEC", "").strip()
sched = int(sched_raw) if sched_raw.isdigit() and int(sched_raw) > 0 else None
wal_on = os.environ.get("WAL_ON", "false").lower() in ("true", "1", "yes")
disk_raw = os.environ.get("DISK_PCT", "").strip()
disk_pct = float(disk_raw) if disk_raw else prev.get("diskUsedPercent")
remote_tgt = os.environ.get("REMOTE_TGT", "").strip()

target = 900
if wal_on:
    guaranteed = min(sched, target) if sched else target
    rpo_status = "meets_target"
    rpo_expl = f"已启用持续 WAL 归档，目标 RPO 为 {target} 秒；单次立即恢复样本年龄仍不等同于持续 RPO 证明。"
elif sched is None:
    guaranteed = None
    rpo_status = "unscheduled"
    rpo_expl = "未启用持续 WAL 归档且未提供计划备份间隔，无法保证持续 RPO。单次立即恢复样本年龄不可作为持续 15 分钟 RPO 达标证据。"
elif sched <= target:
    guaranteed = sched
    rpo_status = "meets_target"
    rpo_expl = f"未启用持续 WAL 归档，实际可保证 RPO 等于计划备份间隔 {sched} 秒。"
else:
    guaranteed = sched
    rpo_status = "exceeds_target_without_wal"
    rpo_expl = f"未启用持续 WAL 归档，实际可保证 RPO 等于计划备份间隔 {sched} 秒（约 {sched/3600:.1f} 小时），超出 {target} 秒（15 分钟）目标。单次立即恢复样本年龄不可作为持续 15 分钟 RPO 达标证据。"

remote_prefixes = ("s3://", "rclone:", "sftp://", "rsync://", "remote:")
if not remote_tgt:
    remote_offsite = {"configured": False, "status": "pending_unconfigured", "targetLabel": None}
elif remote_tgt.lower().startswith(remote_prefixes):
    sanitized_label = re.sub(r"([a-z][a-z0-9+.-]*://)[^@\s/]+@", r"\1", remote_tgt).split("?")[0][:120]
    prev_remote = prev.get("remoteOffsite") if isinstance(prev.get("remoteOffsite"), dict) else {}
    remote_offsite = {
        "configured": True,
        "status": prev_remote.get("status", "pending_unconfigured"),
        "targetLabel": sanitized_label,
    }
else:
    remote_offsite = {"configured": False, "status": "failed", "targetLabel": "rejected-local-path"}

payload = {
    "lastAttemptAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    "lastSuccessAt": prev.get("lastSuccessAt"),
    "lastStatus": "failed",
    "lastError": err_msg,
    "lastBackupId": prev.get("lastBackupId"),
    "backupCreatedAt": prev.get("backupCreatedAt"),
    "scheduledIntervalSeconds": sched,
    "walArchivingEnabled": wal_on,
    "guaranteedRpoSeconds": guaranteed,
    "rpoTargetSeconds": target,
    "rpoGuaranteeStatus": rpo_status,
    "rpoExplanation": rpo_expl,
    "uploadsFileCount": prev.get("uploadsFileCount"),
    "tableCount": prev.get("tableCount"),
    "diskUsedPercent": disk_pct,
    "remoteOffsite": remote_offsite,
}

fd, tmp_path = tempfile.mkstemp(prefix=".status.tmp.", dir=os.path.dirname(os.path.abspath(status_file)))
try:
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp_path, 0o644)
    os.replace(tmp_path, status_file)
except Exception:
    if os.path.exists(tmp_path):
        os.unlink(tmp_path)
    raise
PY
  else
    local ts tmp_path
    ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    tmp_path="${BACKUP_STATUS_FILE}.tmp.$$"
    cat > "${tmp_path}" <<EOF
{"lastAttemptAt":"${ts}","lastSuccessAt":null,"lastStatus":"failed","lastError":"backup script failed (python3 unavailable to preserve previous status)","lastBackupId":null,"backupCreatedAt":null,"scheduledIntervalSeconds":${SCHEDULE_INTERVAL_SECONDS},"walArchivingEnabled":false,"guaranteedRpoSeconds":${SCHEDULE_INTERVAL_SECONDS},"rpoTargetSeconds":900,"rpoGuaranteeStatus":"exceeds_target_without_wal","rpoExplanation":"未启用持续 WAL 归档，实际可保证 RPO 等于计划备份间隔。","uploadsFileCount":null,"tableCount":null,"diskUsedPercent":null,"remoteOffsite":{"configured":false,"status":"pending_unconfigured","targetLabel":null}}
EOF
    chmod 644 "${tmp_path}"
    mv -f "${tmp_path}" "${BACKUP_STATUS_FILE}"
  fi
}

update_status_remote() {
  local new_status="$1"
  local target_label="$2"
  local configured="$3"
  if ! command -v python3 >/dev/null 2>&1 || [[ ! -f "${BACKUP_STATUS_FILE}" ]]; then
    return 0
  fi
  STATUS_FILE="${BACKUP_STATUS_FILE}" \
  NEW_STATUS="${new_status}" \
  TARGET_LABEL="${target_label}" \
  CONFIGURED="${configured}" \
  python3 - <<'PY'
import json, os, tempfile

status_file = os.environ["STATUS_FILE"]
with open(status_file, "r", encoding="utf-8") as f:
    payload = json.load(f)

payload["remoteOffsite"] = {
    "configured": os.environ["CONFIGURED"] == "true",
    "status": os.environ["NEW_STATUS"],
    "targetLabel": os.environ["TARGET_LABEL"] or None,
}
fd, tmp_path = tempfile.mkstemp(prefix=".status.tmp.", dir=os.path.dirname(os.path.abspath(status_file)))
try:
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
        f.flush()
        os.fsync(f.fileno())
    os.chmod(tmp_path, 0o644)
    os.replace(tmp_path, status_file)
except Exception:
    if os.path.exists(tmp_path):
        os.unlink(tmp_path)
    raise
PY
}

cleanup() {
  if [[ -n "${WORK_DIR}" && -d "${WORK_DIR}" ]]; then
    rm -rf "${WORK_DIR}"
  fi
}

on_err() {
  local rc="$?"
  local line_no="${1:-unknown}"
  if [[ "${FAILED_HANDLED}" -eq 0 ]]; then
    FAILED_HANDLED=1
    log "ERROR" "备份执行失败 (exit=${rc}, line=${line_no})"
    write_status_failed "staging-backup.sh exited with code ${rc} at line ${line_no}" || true
  fi
  exit "${rc}"
}

trap cleanup EXIT
trap 'on_err $LINENO' ERR

# 1. 基础前置检查
mkdir -p "${BACKUP_DIR}" "${CONFIG_SNAPSHOT_DIR}"
# BACKUP_DIR 允许 711（仅可穿越读取脱敏 status.json，禁止列目录），密文快照目录严格 700
chmod 711 "${BACKUP_DIR}"
chmod 700 "${CONFIG_SNAPSHOT_DIR}"

if [[ ! -f "${BACKUP_KEY_FILE}" ]]; then
  FAILED_HANDLED=1
  msg="缺少加密密钥文件: ${BACKUP_KEY_FILE}"
  log "ERROR" "${msg}"
  write_status_failed "${msg}"
  exit 1
fi

ENV_FILE="${DEPLOY_DIR}/.env"
if [[ ! -f "${ENV_FILE}" ]]; then
  FAILED_HANDLED=1
  msg="缺少部署环境变量文件: ${ENV_FILE}"
  log "ERROR" "${msg}"
  write_status_failed "${msg}"
  exit 1
fi

BACKUP_ENCRYPTION_KEY="$(tr -d '[:space:]' < "${BACKUP_KEY_FILE}")"
POSTGRES_DB="$(read_env_var POSTGRES_DB "${ENV_FILE}")"
POSTGRES_DB="${POSTGRES_DB:-openforum}"
POSTGRES_USER="$(read_env_var POSTGRES_USER "${ENV_FILE}")"
POSTGRES_USER="${POSTGRES_USER:-postgres}"
POSTGRES_PASSWORD="$(read_env_var POSTGRES_PASSWORD "${ENV_FILE}")"

if [[ -z "${POSTGRES_PASSWORD}" ]]; then
  FAILED_HANDLED=1
  msg="无法从 ${ENV_FILE} 读取 POSTGRES_PASSWORD"
  log "ERROR" "${msg}"
  write_status_failed "${msg}"
  exit 1
fi

BACKUP_DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}"
STATUS_BASENAME="$(basename "${BACKUP_STATUS_FILE}")"
CONTAINER_STATUS_FILE="/data/backups/${STATUS_BASENAME}"

# 2. 运行容器内 backup.ts（AES-256-GCM 加密 + SHA256SUMS + 原子写入 status.json）
log "INFO" "启动数据库与附件加密备份 (mode=${BACKUP_MODE}, interval=${SCHEDULE_INTERVAL_SECONDS}s, retention=${RETENTION_DAYS}d)"
BACKUP_ARGS=(
  "pnpm" "tsx" "ops/backup/backup.ts"
  "--out=/data/backups"
  "--uploads=/data/uploads"
  "--mode=${BACKUP_MODE}"
  "--retention-days=${RETENTION_DAYS}"
  "--schedule-interval-seconds=${SCHEDULE_INTERVAL_SECONDS}"
  "--wal-archiving=${WAL_ARCHIVING_ENABLED}"
  "--status-file=${CONTAINER_STATUS_FILE}"
)
if [[ -n "${REMOTE_TARGET}" ]]; then
  BACKUP_ARGS+=("--remote-target=${REMOTE_TARGET}")
fi

docker run --rm \
  --network "${DB_NETWORK}" \
  -v "${BACKUP_DIR}:/data/backups" \
  -v "${UPLOADS_VOLUME}:/data/uploads:ro" \
  -e "BACKUP_DATABASE_URL=${BACKUP_DATABASE_URL}" \
  -e "BACKUP_ENCRYPTION_KEY=${BACKUP_ENCRYPTION_KEY}" \
  "${TOOLS_IMAGE}" \
  "${BACKUP_ARGS[@]}"

# 释放内存中的明文凭据变量
unset BACKUP_DATABASE_URL POSTGRES_PASSWORD BACKUP_ENCRYPTION_KEY

# 收紧备份快照子目录与密文文件最小权限（仅 root 可读写；status.json 保持 644 供只读挂载的 web 容器读取）
for snap_dir in "${BACKUP_DIR}"/openforum-backup-*; do
  if [[ -d "${snap_dir}" ]]; then
    chmod 700 "${snap_dir}"
    find "${snap_dir}" -maxdepth 1 -type f -exec chmod 600 {} +
  fi
done

# 如果 BACKUP_STATUS_FILE 不在 BACKUP_DIR 根目录，同步一份原子副本至指定位置
if [[ "$(dirname "${BACKUP_STATUS_FILE}")" != "${BACKUP_DIR}" && -f "${BACKUP_DIR}/${STATUS_BASENAME}" ]]; then
  mkdir -p "$(dirname "${BACKUP_STATUS_FILE}")"
  cp -f "${BACKUP_DIR}/${STATUS_BASENAME}" "${BACKUP_STATUS_FILE}.tmp.$$"
  chmod 644 "${BACKUP_STATUS_FILE}.tmp.$$"
  mv -f "${BACKUP_STATUS_FILE}.tmp.$$" "${BACKUP_STATUS_FILE}"
fi

# 3. 打包加密配置快照（必须覆盖全部 7 项部署必需配置；缺失项显式记录 skipped）
log "INFO" "开始打包加密配置快照（检查全部 7 项部署必需配置）..."
WORK_DIR="$(mktemp -d)"
STAGE_DIR="${WORK_DIR}/config-snapshot"
mkdir -p "${STAGE_DIR}"

CONFIG_ITEMS=(
  "${DEPLOY_DIR}/.env|deploy/.env"
  "${DEPLOY_DIR}/compose.override.yml|deploy/compose.override.yml"
  "${DEPLOY_DIR}/legal/operator.json|deploy/legal/operator.json"
  "/etc/caddy/Caddyfile|etc/caddy/Caddyfile"
  "/etc/cron.d/openforum-staging-backup|etc/cron.d/openforum-staging-backup"
  "/etc/logrotate.d/openforum-staging|etc/logrotate.d/openforum-staging"
  "/usr/local/sbin/openforum-staging-backup.sh|usr/local/sbin/openforum-staging-backup.sh"
)

INCLUDED_LIST=()
SKIPPED_LIST=()

for entry in "${CONFIG_ITEMS[@]}"; do
  src="${entry%%|*}"
  rel="${entry#*|}"
  if [[ -f "${src}" && -r "${src}" ]]; then
    mkdir -p "${STAGE_DIR}/$(dirname "${rel}")"
    cp -a "${src}" "${STAGE_DIR}/${rel}"
    INCLUDED_LIST+=("${src}")
  else
    log "WARN" "配置快照跳过缺失/不可读项: ${src}"
    SKIPPED_LIST+=("${src}")
  fi
done

if command -v python3 >/dev/null 2>&1; then
  INCLUDED_JOINED="$(IFS=$'\n'; echo "${INCLUDED_LIST[*]-}")" \
  SKIPPED_JOINED="$(IFS=$'\n'; echo "${SKIPPED_LIST[*]-}")" \
  SNAPSHOT_STAMP="${STAMP}" \
  STAGE_DIR="${STAGE_DIR}" \
  python3 - <<'PY'
import json, os

inc = [x for x in os.environ.get("INCLUDED_JOINED", "").splitlines() if x]
skp = [x for x in os.environ.get("SKIPPED_JOINED", "").splitlines() if x]
manifest = {
    "snapshotStamp": os.environ["SNAPSHOT_STAMP"],
    "expectedCount": 7,
    "includedCount": len(inc),
    "skippedCount": len(skp),
    "included": inc,
    "skipped": [{"path": p, "reason": "missing_or_unreadable"} for p in skp],
    "complete": len(skp) == 0,
}
with open(os.path.join(os.environ["STAGE_DIR"], "snapshot-manifest.json"), "w", encoding="utf-8") as f:
    json.dump(manifest, f, ensure_ascii=False, indent=2)
    f.write("\n")
PY
fi

SNAPSHOT_FILE="${CONFIG_SNAPSHOT_DIR}/config-snapshot-${STAMP}.tar.gz.enc"
tar -czf - -C "${STAGE_DIR}" . \
  | openssl enc -aes-256-cbc -pbkdf2 -salt \
      -pass "file:${BACKUP_KEY_FILE}" \
      -out "${SNAPSHOT_FILE}.tmp"
mv -f "${SNAPSHOT_FILE}.tmp" "${SNAPSHOT_FILE}"
chmod 600 "${SNAPSHOT_FILE}"
sha256sum "${SNAPSHOT_FILE}" > "${SNAPSHOT_FILE}.sha256"

# 验证配置快照可解密列出内容
openssl enc -d -aes-256-cbc -pbkdf2 \
  -pass "file:${BACKUP_KEY_FILE}" \
  -in "${SNAPSHOT_FILE}" | tar -tzf - >/dev/null

log "INFO" "配置快照完成: ${SNAPSHOT_FILE} (included=${#INCLUDED_LIST[@]}/7, skipped=${#SKIPPED_LIST[@]})"

# 清理过期配置快照
find "${CONFIG_SNAPSHOT_DIR}" -maxdepth 1 -type f -name "config-snapshot-*" -mtime "+${RETENTION_DAYS}" -delete || true

# 4. 30 GB 系统盘高水位防写满保护（≥ 80% 仅保留最新 3 份）
DISK_PCT="$(get_disk_used_percent "${BACKUP_DIR}")"
if [[ -n "${DISK_PCT}" && "${DISK_PCT}" -ge "${DISK_HIGH_WATERMARK}" ]]; then
  log "WARN" "磁盘使用率 ${DISK_PCT}% >= ${DISK_HIGH_WATERMARK}%，自动裁剪仅保留最新 ${KEEP_ON_HIGH_DISK} 份备份"
  mapfile -t ALL_BACKUPS < <(find "${BACKUP_DIR}" -maxdepth 1 -type d -name "openforum-backup-*" | sort)
  TOTAL_COUNT="${#ALL_BACKUPS[@]}"
  if [[ "${TOTAL_COUNT}" -gt "${KEEP_ON_HIGH_DISK}" ]]; then
    PRUNE_COUNT="$((TOTAL_COUNT - KEEP_ON_HIGH_DISK))"
    for ((i = 0; i < PRUNE_COUNT; i++)); do
      log "WARN" "磁盘保护清理旧备份: ${ALL_BACKUPS[$i]}"
      rm -rf "${ALL_BACKUPS[$i]}"
    done
  fi
fi

# 5. 可选异机同步钩子（严禁把本机路径当异机备份）
if [[ -z "${REMOTE_TARGET}" ]]; then
  log "INFO" "异机备份未配置，保持 remoteOffsite.status=pending_unconfigured"
else
  LATEST_BACKUP_DIR="$(find "${BACKUP_DIR}" -maxdepth 1 -type d -name "openforum-backup-*" | sort | tail -n 1 || true)"
  if [[ -z "${LATEST_BACKUP_DIR}" ]]; then
    log "WARN" "未找到最新备份目录，跳过异机同步"
    update_status_remote "failed" "missing-latest-backup" "false"
  elif [[ "${REMOTE_TARGET}" == s3://* ]]; then
    if ! command -v aws >/dev/null 2>&1; then
      log "WARN" "已配置 BACKUP_REMOTE_S3_URI 但宿主机缺少 aws CLI"
      update_status_remote "failed" "${REMOTE_TARGET%%\?*}" "true"
      [[ "${FAIL_ON_OFFSITE_ERROR}" == "1" ]] && exit 1
    elif aws s3 sync "${LATEST_BACKUP_DIR}" "${REMOTE_TARGET%/}/$(basename "${LATEST_BACKUP_DIR}")" --only-show-errors \
      && aws s3 cp "${SNAPSHOT_FILE}" "${REMOTE_TARGET%/}/config-snapshots/$(basename "${SNAPSHOT_FILE}")" --only-show-errors; then
      log "INFO" "已同步至 S3 兼容远程目标"
      update_status_remote "synced" "${REMOTE_TARGET%%\?*}" "true"
    else
      log "ERROR" "S3 异机同步失败"
      update_status_remote "failed" "${REMOTE_TARGET%%\?*}" "true"
      [[ "${FAIL_ON_OFFSITE_ERROR}" == "1" ]] && exit 1
    fi
  elif [[ "${REMOTE_TARGET}" == rclone:* ]]; then
    RCLONE_DEST="${REMOTE_TARGET#rclone:}"
    if ! command -v rclone >/dev/null 2>&1; then
      log "WARN" "已配置 RCLONE_REMOTE 但宿主机缺少 rclone CLI"
      update_status_remote "failed" "${REMOTE_TARGET%%\?*}" "true"
      [[ "${FAIL_ON_OFFSITE_ERROR}" == "1" ]] && exit 1
    elif rclone copy "${LATEST_BACKUP_DIR}" "${RCLONE_DEST%/}/$(basename "${LATEST_BACKUP_DIR}")" \
      && rclone copy "${SNAPSHOT_FILE}" "${RCLONE_DEST%/}/config-snapshots"; then
      log "INFO" "已通过 rclone 同步至远程目标"
      update_status_remote "synced" "${REMOTE_TARGET%%\?*}" "true"
    else
      log "ERROR" "rclone 异机同步失败"
      update_status_remote "failed" "${REMOTE_TARGET%%\?*}" "true"
      [[ "${FAIL_ON_OFFSITE_ERROR}" == "1" ]] && exit 1
    fi
  else
    case "${REMOTE_TARGET}" in
      sftp://*|rsync://*|remote:*)
        log "WARN" "异机目标协议有效但脚本未内置自动同步器，保持当前校验状态"
        ;;
      *)
        log "WARN" "拒绝将本机/非法路径作为异机备份目标，已保持失败状态"
        update_status_remote "failed" "rejected-local-path" "false"
        ;;
    esac
  fi
fi

log "INFO" "OpenForum 测试服务器备份流程完成 (status=${BACKUP_STATUS_FILE})"
