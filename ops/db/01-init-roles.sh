#!/bin/sh
set -eu

# 仅在 PostgreSQL 首次初始化空数据卷时由 /docker-entrypoint-initdb.d 执行。
# 先应用角色与默认权限边界，再从环境变量安全注入角色密码（不在脚本内硬编码任何口令）。

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -f /opt/openforum/init-roles.sql

if [ -n "${OPENFORUM_MIGRATOR_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    -v pw="$OPENFORUM_MIGRATOR_PASSWORD" <<'SQL'
ALTER ROLE openforum_migrator WITH LOGIN PASSWORD :'pw';
SQL
fi

if [ -n "${OPENFORUM_APP_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    -v pw="$OPENFORUM_APP_PASSWORD" <<'SQL'
ALTER ROLE openforum_app WITH LOGIN PASSWORD :'pw';
SQL
fi

if [ -n "${OPENFORUM_CLEANER_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    -v pw="$OPENFORUM_CLEANER_PASSWORD" <<'SQL'
ALTER ROLE openforum_cleaner WITH LOGIN PASSWORD :'pw';
SQL
fi
