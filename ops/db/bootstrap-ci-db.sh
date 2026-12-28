#!/bin/sh
set -eu

# OpenForum CI / 隔离测试库 PostgreSQL 角色引导与权限边界核验脚本
# 复用仓库既有 ops/db/init-roles.sql，严禁硬编码口令或在日志中回显密码。
#
# 模式 1（默认，迁移前引导）：
#   必需环境变量：
#     PG_SUPERUSER_URL            超级用户连接串（指向目标空库，例如 postgresql://postgres:***@127.0.0.1:5432/openforum_test）
#     OPENFORUM_MIGRATOR_PASSWORD 迁移角色临时随机口令
#     OPENFORUM_APP_PASSWORD      应用角色临时随机口令
#     OPENFORUM_CLEANER_PASSWORD  清理角色临时随机口令
#   可选环境变量：
#     MIGRATION_DATABASE_URL      若提供则同步核验 openforum_migrator 连接身份
#     DATABASE_URL                若提供则同步核验 openforum_app 连接身份
#
# 模式 2（--verify-post-migrate，迁移后权限边界验证）：
#   必需环境变量：
#     MIGRATION_DATABASE_URL      openforum_migrator 连接串
#     DATABASE_URL                openforum_app 连接串
#   可选环境变量：
#     CLEANER_DATABASE_URL        若提供则同步核验 openforum_cleaner 连接身份与只读保护

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
INIT_SQL="$SCRIPT_DIR/init-roles.sql"

if [ ! -f "$INIT_SQL" ]; then
  echo "[bootstrap-ci-db] 缺少 $INIT_SQL" >&2
  exit 1
fi

verify_role_identity() {
  label="$1"
  conn="$2"
  expected="$3"
  actual=$(psql "$conn" -v ON_ERROR_STOP=1 -At -c "SELECT current_user;")
  if [ "$actual" != "$expected" ]; then
    echo "[bootstrap-ci-db] $label 身份不匹配: expected=$expected actual=$actual" >&2
    exit 1
  fi
  echo "[bootstrap-ci-db] verified identity: $label -> $actual"
}

assert_sql_denied() {
  label="$1"
  conn="$2"
  sql="$3"
  if output=$(psql "$conn" -v ON_ERROR_STOP=1 -c "$sql" 2>&1); then
    echo "[bootstrap-ci-db] 安全边界失败（未被拒绝）: $label" >&2
    exit 1
  fi
  case "$output" in
    *"permission denied"*|*"must be owner"*|*"cannot execute"*)
      echo "[bootstrap-ci-db] verified denied: $label"
      ;;
    *)
      echo "[bootstrap-ci-db] 非预期的拒绝错误 ($label): $output" >&2
      exit 1
      ;;
  esac
}

if [ "${1:-}" = "--verify-post-migrate" ]; then
  : "${MIGRATION_DATABASE_URL:?缺少 MIGRATION_DATABASE_URL}"
  : "${DATABASE_URL:?缺少 DATABASE_URL}"

  verify_role_identity "MIGRATION_DATABASE_URL" "$MIGRATION_DATABASE_URL" "openforum_migrator"
  verify_role_identity "DATABASE_URL" "$DATABASE_URL" "openforum_app"
  if [ -n "${CLEANER_DATABASE_URL:-}" ]; then
    verify_role_identity "CLEANER_DATABASE_URL" "$CLEANER_DATABASE_URL" "openforum_cleaner"
  fi

  # 1. openforum_app 具备基础业务表读权限
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c 'SELECT count(*) FROM public."settings";' >/dev/null
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At -c 'SELECT count(*) FROM public."categories";' >/dev/null
  echo "[bootstrap-ci-db] verified read: openforum_app -> settings, categories"

  # 2. openforum_app 禁止篡改迁移元表、禁止对不可变表执行 UPDATE/DELETE、禁止 DDL
  assert_sql_denied \
    "openforum_app INSERT _openforum_migrations" \
    "$DATABASE_URL" \
    'INSERT INTO public."_openforum_migrations" ("tag", "checksum") VALUES ('"'__probe__'"', '"'__probe__'"');'
  assert_sql_denied \
    "openforum_app DELETE audit" \
    "$DATABASE_URL" \
    'DELETE FROM public."audit" WHERE false;'
  assert_sql_denied \
    "openforum_app UPDATE entries" \
    "$DATABASE_URL" \
    'UPDATE public."entries" SET "delta" = "delta" WHERE false;'
  assert_sql_denied \
    "openforum_app CREATE TABLE in public" \
    "$DATABASE_URL" \
    'CREATE TABLE public."__openforum_ddl_probe" (id int);'

  # 3. 若配置了 CLEANER_DATABASE_URL，验证清理角色不可篡改不可变表
  if [ -n "${CLEANER_DATABASE_URL:-}" ]; then
    assert_sql_denied \
      "openforum_cleaner DELETE audit" \
      "$CLEANER_DATABASE_URL" \
      'DELETE FROM public."audit" WHERE false;'
  fi

  echo "[bootstrap-ci-db] post-migrate role boundary checks passed."
  exit 0
fi

: "${PG_SUPERUSER_URL:?缺少 PG_SUPERUSER_URL}"
: "${OPENFORUM_MIGRATOR_PASSWORD:?缺少 OPENFORUM_MIGRATOR_PASSWORD}"
: "${OPENFORUM_APP_PASSWORD:?缺少 OPENFORUM_APP_PASSWORD}"
: "${OPENFORUM_CLEANER_PASSWORD:?缺少 OPENFORUM_CLEANER_PASSWORD}"

# 1. 对目标库执行既有 init-roles.sql（幂等创建扩展、角色与默认权限边界）
psql "$PG_SUPERUSER_URL" -v ON_ERROR_STOP=1 -f "$INIT_SQL" >/dev/null

# 2. 通过 psql 变量安全设置随机密码并开启 LOGIN（不在命令行或输出中暴露口令）
psql "$PG_SUPERUSER_URL" -v ON_ERROR_STOP=1 \
  -v migrator_pw="$OPENFORUM_MIGRATOR_PASSWORD" \
  -v app_pw="$OPENFORUM_APP_PASSWORD" \
  -v cleaner_pw="$OPENFORUM_CLEANER_PASSWORD" >/dev/null <<'SQL'
ALTER ROLE openforum_migrator WITH LOGIN PASSWORD :'migrator_pw';
ALTER ROLE openforum_app WITH LOGIN PASSWORD :'app_pw';
ALTER ROLE openforum_cleaner WITH LOGIN PASSWORD :'cleaner_pw';
SQL

# 3. 核验三角色均存在、可登录且非超级用户
role_count=$(psql "$PG_SUPERUSER_URL" -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT count(*)
FROM pg_roles
WHERE rolname IN ('openforum_migrator', 'openforum_app', 'openforum_cleaner')
  AND rolcanlogin = true
  AND rolsuper = false
  AND rolcreatedb = false
  AND rolcreaterole = false;
SQL
)
if [ "$role_count" != "3" ]; then
  echo "[bootstrap-ci-db] 角色状态校验失败，符合条件的非超管登录角色数: $role_count (期望 3)" >&2
  exit 1
fi
echo "[bootstrap-ci-db] roles ready: openforum_migrator, openforum_app, openforum_cleaner (non-superuser)"

# 4. 可选：验证调用方传入的连接串身份
if [ -n "${MIGRATION_DATABASE_URL:-}" ]; then
  verify_role_identity "MIGRATION_DATABASE_URL" "$MIGRATION_DATABASE_URL" "openforum_migrator"
fi
if [ -n "${DATABASE_URL:-}" ]; then
  verify_role_identity "DATABASE_URL" "$DATABASE_URL" "openforum_app"
fi
if [ -n "${CLEANER_DATABASE_URL:-}" ]; then
  verify_role_identity "CLEANER_DATABASE_URL" "$CLEANER_DATABASE_URL" "openforum_cleaner"
fi
