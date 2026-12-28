#!/bin/sh
# OpenForum 隔离恢复脚本（POSIX sh）
# 严格遵循 docs/14-operations.md：禁止覆盖唯一原库，恢复后先冻结发奖/外发并执行对账。
set -eu

BACKUP_DIR="${1:-}"
TARGET_DB_URL="${TARGET_DB_URL:-}"
TARGET_UPLOADS_DIR="${TARGET_UPLOADS_DIR:-}"

if [ -z "${BACKUP_DIR}" ] || [ -z "${TARGET_DB_URL}" ]; then
  echo "用法: TARGET_DB_URL=postgres://.../openforum_restore_tmp [TARGET_UPLOADS_DIR=/data/uploads_restore] $0 <backup_dir>" >&2
  exit 1
fi

case "${TARGET_DB_URL}" in
  */openforum|*/openforum\?*)
    echo "[restore.sh] 安全护栏拒绝: 禁止覆盖 openforum 主库！请指向新建隔离空库。" >&2
    exit 1
    ;;
esac

if [ ! -f "${BACKUP_DIR}/SHA256SUMS" ]; then
  echo "[restore.sh] 错误: 缺少 SHA256SUMS 清单" >&2
  exit 1
fi

echo "[restore.sh] 1/5 校验备份包 SHA-256 摘要..."
(
  cd "${BACKUP_DIR}"
  sha256sum -c SHA256SUMS
)

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "${WORK_DIR}"' EXIT

DUMP_FILE="${BACKUP_DIR}/database.dump"
if [ -f "${BACKUP_DIR}/database.dump.enc" ]; then
  if [ -z "${BACKUP_ENCRYPTION_PASSPHRASE:-}" ]; then
    echo "[restore.sh] 错误: 备份已加密，请提供 BACKUP_ENCRYPTION_PASSPHRASE" >&2
    exit 1
  fi
  DUMP_FILE="${WORK_DIR}/database.dump"
  openssl enc -d -aes-256-cbc -pbkdf2 \
    -pass env:BACKUP_ENCRYPTION_PASSPHRASE \
    -in "${BACKUP_DIR}/database.dump.enc" \
    -out "${DUMP_FILE}"
fi

echo "[restore.sh] 2/5 校验 pg_restore --list..."
pg_restore --list "${DUMP_FILE}" > "${WORK_DIR}/toc.txt"

START_TS="$(date +%s)"
echo "[restore.sh] 3/5 向隔离目标库真实恢复..."
pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error \
  --dbname="${TARGET_DB_URL}" "${DUMP_FILE}"

if [ -n "${TARGET_UPLOADS_DIR}" ]; then
  mkdir -p "${TARGET_UPLOADS_DIR}"
  if [ -f "${BACKUP_DIR}/uploads.tar.gz.enc" ]; then
    tar_src="${WORK_DIR}/uploads.tar.gz"
    openssl enc -d -aes-256-cbc -pbkdf2 \
      -pass env:BACKUP_ENCRYPTION_PASSPHRASE \
      -in "${BACKUP_DIR}/uploads.tar.gz.enc" \
      -out "${tar_src}"
    tar -xzf "${tar_src}" -C "${TARGET_UPLOADS_DIR}"
  elif [ -f "${BACKUP_DIR}/uploads.tar.gz" ]; then
    tar -xzf "${BACKUP_DIR}/uploads.tar.gz" -C "${TARGET_UPLOADS_DIR}"
  fi
fi

END_TS="$(date +%s)"
echo "[restore.sh] 4/5 恢复耗时 $((END_TS - START_TS))s"
echo "[restore.sh] 5/5 必做恢复后收尾步骤（切流前）:"
echo "  - 保持 SMTP 与抽奖发奖冻结（features.giveaways=false）"
echo "  - DATABASE_URL=${TARGET_DB_URL} pnpm replay-deletions"
echo "  - 清空 user_sessions 与待发邮件/任务队列"
echo "  - DATABASE_URL=${TARGET_DB_URL} pnpm reconcile --auto-freeze"
echo "  - pnpm reindex"
