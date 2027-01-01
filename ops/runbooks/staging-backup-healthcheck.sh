#!/usr/bin/env bash
# OpenForum v1.2 RC.4.1 备份健康巡检与告警模板
# 建议安装路径: /usr/local/sbin/openforum-staging-backup-healthcheck.sh (chmod 700)
# 建议 Cron 频率: 每小时一次 (15 * * * * root /usr/local/sbin/openforum-staging-backup-healthcheck.sh)
# 退出码: 存在 critical 告警时返回 2（或脚本执行异常返回非零）；正常/仅 info/warning 返回 0。
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/openforum}"
BACKUP_STATUS_FILE="${BACKUP_STATUS_FILE:-${BACKUP_DIR}/status.json}"
TOOLS_IMAGE="${TOOLS_IMAGE:-openforum-tools:rc4}"
USE_DOCKER="${HEALTHCHECK_USE_DOCKER:-true}"
ALERT_LOG_FILE="${BACKUP_ALERT_LOG_FILE:-/var/log/openforum-backup-health.log}"
ALERT_WEBHOOK_URL="${BACKUP_ALERT_WEBHOOK_URL:-}"
ALERT_ON_WARNING="${BACKUP_ALERT_ON_WARNING:-false}"

mkdir -p "$(dirname "${ALERT_LOG_FILE}")" 2>/dev/null || true

STATUS_BASENAME="$(basename "${BACKUP_STATUS_FILE}")"

REPORT_JSON=""
RC=0

if [[ "${USE_DOCKER}" == "true" ]]; then
  REPORT_DIR="$(dirname "${BACKUP_STATUS_FILE}")"
  if REPORT_JSON="$(docker run --rm \
    -v "${BACKUP_DIR}:/data/backups:ro" \
    -v "${REPORT_DIR}:/data/status:ro" \
    "${TOOLS_IMAGE}" \
    pnpm tsx ops/backup/check-backup-health.ts \
      --status-file="/data/status/${STATUS_BASENAME}" \
      --backup-dir=/data/backups 2>&1)"; then
    RC=0
  else
    RC=$?
  fi
else
  if REPORT_JSON="$(pnpm tsx ops/backup/check-backup-health.ts \
    --status-file="${BACKUP_STATUS_FILE}" \
    --backup-dir="${BACKUP_DIR}" 2>&1)"; then
    RC=0
  else
    RC=$?
  fi
fi

TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "${REPORT_JSON}"

# 写入结构化 JSON 行日志（单行脱敏追加，配合 logrotate 管理）
if command -v python3 >/dev/null 2>&1; then
  RAW_REPORT="${REPORT_JSON}" CHECK_RC="${RC}" CHECK_TS="${TS}" python3 - <<'PY' >> "${ALERT_LOG_FILE}" 2>/dev/null || true
import json, os, re

raw = os.environ.get("RAW_REPORT", "")
rc = int(os.environ.get("CHECK_RC", "0"))
ts = os.environ.get("CHECK_TS", "")
try:
    parsed = json.loads(raw)
except Exception:
    safe = re.sub(r"postgres(?:ql)?://\S+", "[REDACTED_DSN]", raw, flags=re.I)[:500]
    parsed = {"overallSeverity": "critical" if rc != 0 else "info", "parseError": safe}

entry = {
    "loggedAt": ts,
    "exitCode": rc,
    "report": parsed,
}
print(json.dumps(entry, ensure_ascii=False))
PY
else
  printf '{"loggedAt":"%s","exitCode":%d}\n' "${TS}" "${RC}" >> "${ALERT_LOG_FILE}" 2>/dev/null || true
fi

# 判断是否触发可选 Webhook 告警（默认仅 critical；若 BACKUP_ALERT_ON_WARNING=true 则包含 warning）
SHOULD_NOTIFY=0
if [[ "${RC}" -ne 0 ]]; then
  SHOULD_NOTIFY=1
elif [[ "${ALERT_ON_WARNING}" == "true" ]] && echo "${REPORT_JSON}" | grep -q '"overallSeverity": "warning"'; then
  SHOULD_NOTIFY=1
fi

if [[ "${SHOULD_NOTIFY}" -eq 1 && -n "${ALERT_WEBHOOK_URL}" ]]; then
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 10 \
      -H "Content-Type: application/json" \
      -X POST \
      --data "${REPORT_JSON}" \
      "${ALERT_WEBHOOK_URL}" >/dev/null 2>&1 || true
  fi
fi

exit "${RC}"
