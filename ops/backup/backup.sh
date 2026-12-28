#!/bin/sh
# OpenForum 生产/容器备份脚本（POSIX sh）
# 用法: BACKUP_DATABASE_URL=postgres://... UPLOAD_DIR=/data/uploads BACKUP_DIR=/data/backups ./ops/backup/backup.sh
# 严禁将明文 .env、私钥或生产凭据打入备份包。
set -eu

BACKUP_DIR="${BACKUP_DIR:-/data/backups}"
UPLOAD_DIR="${UPLOAD_DIR:-/data/uploads}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
DB_SCHEMA="${DB_SCHEMA:-public}"
STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
TARGET_DIR="${BACKUP_DIR}/openforum-backup-${STAMP}"

if [ -z "${BACKUP_DATABASE_URL:-}" ]; then
  echo "[backup.sh] 错误: 未设置 BACKUP_DATABASE_URL" >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}"

echo "[backup.sh] 开始导出 PostgreSQL 逻辑快照 (${DB_SCHEMA})..."
START_TS="$(date +%s)"
pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --schema="${DB_SCHEMA}" \
  --file="${TARGET_DIR}/database.dump" \
  "${BACKUP_DATABASE_URL}"

echo "[backup.sh] 校验归档可读性 (pg_restore --list)..."
pg_restore --list "${TARGET_DIR}/database.dump" > "${TARGET_DIR}/database.toc"

if [ -d "${UPLOAD_DIR}" ]; then
  echo "[backup.sh] 归档附件目录（排除 .env 与私钥）..."
  tar \
    --exclude=".env" \
    --exclude="*.env" \
    --exclude="*.pem" \
    --exclude="*.key" \
    -czf "${TARGET_DIR}/uploads.tar.gz" \
    -C "${UPLOAD_DIR}" .
fi

if [ -n "${BACKUP_ENCRYPTION_PASSPHRASE:-}" ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "[backup.sh] 错误: 指定了加密口令但未找到 openssl" >&2
    exit 1
  fi
  echo "[backup.sh] 使用 AES-256-CBC + PBKDF2 加密备份文件..."
  openssl enc -aes-256-cbc -pbkdf2 -salt \
    -pass env:BACKUP_ENCRYPTION_PASSPHRASE \
    -in "${TARGET_DIR}/database.dump" \
    -out "${TARGET_DIR}/database.dump.enc"
  rm -f "${TARGET_DIR}/database.dump"
  if [ -f "${TARGET_DIR}/uploads.tar.gz" ]; then
    openssl enc -aes-256-cbc -pbkdf2 -salt \
      -pass env:BACKUP_ENCRYPTION_PASSPHRASE \
      -in "${TARGET_DIR}/uploads.tar.gz" \
      -out "${TARGET_DIR}/uploads.tar.gz.enc"
    rm -f "${TARGET_DIR}/uploads.tar.gz"
  fi
fi

END_TS="$(date +%s)"
DURATION_SEC="$((END_TS - START_TS))"
cat > "${TARGET_DIR}/meta.json" <<EOF
{
  "backupId": "openforum-backup-${STAMP}",
  "createdAt": "${STAMP}",
  "schema": "${DB_SCHEMA}",
  "durationSeconds": ${DURATION_SEC},
  "rpoTargetSeconds": 900,
  "rtoTargetSeconds": 7200,
  "excludesSecrets": true
}
EOF

(
  cd "${TARGET_DIR}"
  rm -f SHA256SUMS .SHA256SUMS.tmp
  sha256sum ./* > .SHA256SUMS.tmp
  mv .SHA256SUMS.tmp SHA256SUMS
)

echo "[backup.sh] 清理超过 ${RETENTION_DAYS} 天的旧备份..."
find "${BACKUP_DIR}" -maxdepth 1 -type d -name "openforum-backup-*" -mtime "+${RETENTION_DAYS}" -exec rm -rf {} +

echo "[backup.sh] 备份完成: ${TARGET_DIR} (耗时 ${DURATION_SEC}s)"
