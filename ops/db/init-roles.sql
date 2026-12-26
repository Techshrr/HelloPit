-- OpenForum v1.2 PostgreSQL 角色与默认权限边界初始化脚本
-- 注意：严禁在此文件硬编码生产或弱口令。
-- 密码由外部运维或本地初始化脚本 (ops/db/01-init-roles.sh) 通过 psql 变量注入：
--   psql -v ON_ERROR_STOP=1 \
--        -v migrator_pw="$OPENFORUM_MIGRATOR_PASSWORD" \
--        -v app_pw="$OPENFORUM_APP_PASSWORD" \
--        -v cleaner_pw="$OPENFORUM_CLEANER_PASSWORD" \
--        -f ops/db/init-roles.sql

-- 0. 预装业务必需扩展（由初始化 superuser 执行，避免迁移角色缺乏 CREATE EXTENSION 权限）
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. 仅创建缺失角色（初始为 NOLOGIN，由授权脚本按环境开启 LOGIN 与设置随机密码）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openforum_migrator') THEN
    CREATE ROLE openforum_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openforum_app') THEN
    CREATE ROLE openforum_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'openforum_cleaner') THEN
    CREATE ROLE openforum_cleaner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;

-- 2. 收紧 public schema 默认权限：应用角色与清理角色禁止 DDL
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO openforum_app, openforum_cleaner;
GRANT USAGE, CREATE ON SCHEMA public TO openforum_migrator;

-- 3. 限制数据库访问权限
DO $$
DECLARE
  db_name text := current_database();
BEGIN
  EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', db_name);
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO openforum_migrator, openforum_app, openforum_cleaner', db_name);
END
$$;

-- 4. 由 openforum_migrator 创建的后续对象默认权限：
--    - openforum_app 仅 DML（SELECT/INSERT/UPDATE/DELETE），无 ALTER/DROP/TRUNCATE
--    - openforum_cleaner 默认仅 SELECT，具体可清理表（如过期会话/临时外链/隐私墓碑）在 M1 迁移按表显式授权 DELETE
ALTER DEFAULT PRIVILEGES FOR ROLE openforum_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO openforum_app;
ALTER DEFAULT PRIVILEGES FOR ROLE openforum_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO openforum_app;
ALTER DEFAULT PRIVILEGES FOR ROLE openforum_migrator IN SCHEMA public
  GRANT SELECT ON TABLES TO openforum_cleaner;
