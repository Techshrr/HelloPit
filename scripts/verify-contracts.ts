import fs from "node:fs";
import path from "node:path";
import { CONTRACT_REGISTRY, getRegistryStats } from "../src/contracts/registry";
import { ApiErrorEnvelopeSchema } from "../src/contracts/common";

interface OpenApiParameter {
  name: string;
  in: string;
  required?: boolean;
}

interface OpenApiOperation {
  operationId: string;
  tags?: string[];
  summary?: string;
  "x-access"?: string;
  parameters?: OpenApiParameter[];
  responses?: Record<
    string,
    {
      content?: Record<
        string,
        {
          schema?: {
            required?: string[];
            properties?: {
              ok?: { const?: boolean };
              data?: { $ref?: string };
              error?: { $ref?: string };
            };
          };
        }
      >;
    }
  >;
}

interface OpenApiSpec {
  openapi: string;
  servers?: Array<{ url: string }>;
  paths: Record<string, Record<string, OpenApiOperation>>;
  components: {
    schemas: Record<
      string,
      {
        required?: string[];
        properties?: Record<string, unknown>;
      }
    >;
  };
}

function main(): void {
  const rootDir = process.cwd();
  const openapiPath = path.join(rootDir, "contracts", "openapi.json");
  const routesDefPath = path.join(rootDir, "contracts", "routes.def");
  const settingsJsonPath = path.join(rootDir, "contracts", "settings.json");

  const errors: string[] = [];

  const openapi = JSON.parse(fs.readFileSync(openapiPath, "utf8")) as OpenApiSpec;
  const routesDefLines = fs
    .readFileSync(routesDefPath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  // 1. 校验 registry 内部唯一性与统计数
  const seenKey = new Set<string>();
  const seenOpId = new Set<string>();
  const registryMap = new Map<string, (typeof CONTRACT_REGISTRY)[number]>();

  for (const entry of CONTRACT_REGISTRY) {
    const key = `${entry.method} ${entry.path}`;
    if (seenKey.has(key)) {
      errors.push(`[registry] 重复方法+路径: ${key}`);
    }
    seenKey.add(key);
    registryMap.set(key, entry);

    if (seenOpId.has(entry.operationId)) {
      errors.push(`[registry] 重复 operationId: ${entry.operationId}`);
    }
    seenOpId.add(entry.operationId);

    if (entry.responseFormat === "json" && !entry.responseSchema) {
      errors.push(`[registry] JSON 接口缺少 responseSchema: ${key}`);
    }
  }

  // 2. 逐条对照 openapi.json
  const openapiKeys = new Set<string>();
  for (const [apiPath, methods] of Object.entries(openapi.paths)) {
    for (const [methodLower, op] of Object.entries(methods)) {
      const method = methodLower.toUpperCase();
      const key = `${method} ${apiPath}`;
      openapiKeys.add(key);

      const reg = registryMap.get(key);
      if (!reg) {
        errors.push(`[openapi -> registry] 缺失接口: ${key} (${op.operationId})`);
        continue;
      }
      if (reg.operationId !== op.operationId) {
        errors.push(
          `[operationId] 不一致 ${key}: registry=${reg.operationId}, openapi=${op.operationId}`,
        );
      }
      if (reg.permission !== op["x-access"]) {
        errors.push(
          `[permission] 不一致 ${key}: registry=${reg.permission}, openapi=${op["x-access"]}`,
        );
      }
      const tag = op.tags?.[0];
      if (tag && reg.tag !== tag) {
        errors.push(`[tag] 不一致 ${key}: registry=${reg.tag}, openapi=${tag}`);
      }

      // 校验必须头（CSRF / Idempotency-Key / If-Match）
      const reqHeaders = new Set(
        (op.parameters ?? [])
          .filter((p) => p.in === "header" && p.required)
          .map((p) => p.name),
      );
      if (reg.requiresCsrf !== reqHeaders.has("X-CSRF-Token")) {
        errors.push(
          `[X-CSRF-Token] 不一致 ${key}: registry=${reg.requiresCsrf}, openapi=${reqHeaders.has("X-CSRF-Token")}`,
        );
      }
      if (reg.requiresIdempotency !== reqHeaders.has("Idempotency-Key")) {
        errors.push(
          `[Idempotency-Key] 不一致 ${key}: registry=${reg.requiresIdempotency}, openapi=${reqHeaders.has("Idempotency-Key")}`,
        );
      }
      if (reg.requiresIfMatch !== reqHeaders.has("If-Match")) {
        errors.push(
          `[If-Match] 不一致 ${key}: registry=${reg.requiresIfMatch}, openapi=${reqHeaders.has("If-Match")}`,
        );
      }

      // 校验响应结构名一致
      const okResp =
        op.responses?.["200"] ?? op.responses?.["201"] ?? op.responses?.["202"];
      const ref = okResp?.content?.["application/json"]?.schema?.properties?.data?.$ref;
      if (ref) {
        const schemaName = ref.split("/").pop();
        if (schemaName && reg.responseSchemaName !== schemaName) {
          errors.push(
            `[responseSchemaName] 不一致 ${key}: registry=${reg.responseSchemaName}, openapi=${schemaName}`,
          );
        }
      }

      // 校验错误信封结构一致
      const defSchema = op.responses?.default?.content?.["application/json"]?.schema;
      if (defSchema) {
        if (defSchema.properties?.ok?.const !== false) {
          errors.push(`[error envelope] ${key} default response ok.const !== false`);
        }
        if (defSchema.properties?.error?.$ref !== "#/components/schemas/Error") {
          errors.push(`[error envelope] ${key} default response error.$ref 异常`);
        }
      }
    }
  }

  for (const key of registryMap.keys()) {
    if (!openapiKeys.has(key)) {
      errors.push(`[registry -> openapi] 多余未定义接口: ${key}`);
    }
  }

  // 3. 逐条对照 routes.def
  const routesDefKeys = new Set<string>();
  for (const line of routesDefLines) {
    const parts = line.split(/\s+/);
    const method = parts[0]?.toUpperCase() ?? "";
    const apiPath = parts[1] ?? "";
    const access = parts[2] ?? "";
    const key = `${method} ${apiPath}`;
    routesDefKeys.add(key);

    const reg = registryMap.get(key);
    if (!reg) {
      errors.push(`[routes.def -> registry] 缺失接口: ${key}`);
      continue;
    }
    if (reg.permission !== access) {
      errors.push(
        `[routes.def permission] 不一致 ${key}: registry=${reg.permission}, routes.def=${access}`,
      );
    }
  }

  for (const key of registryMap.keys()) {
    if (!routesDefKeys.has(key)) {
      errors.push(`[registry -> routes.def] 多余接口: ${key}`);
    }
  }

  // 4. 校验 OpenAPI Error Schema 必填字段与 Zod ApiErrorEnvelopeSchema 一致
  const oaError = openapi.components.schemas.Error;
  const requiredFields = new Set(oaError?.required ?? []);
  for (const f of ["code", "message", "requestId"]) {
    if (!requiredFields.has(f)) {
      errors.push(`[Error schema] OpenAPI Error 缺少必填字段 ${f}`);
    }
  }
  const sampleErrCheck = ApiErrorEnvelopeSchema.safeParse({
    ok: false,
    error: {
      code: "VERSION_CONFLICT",
      message: "版本冲突",
      requestId: "req_verify_1",
      details: { currentVersion: 2 },
    },
  });
  if (!sampleErrCheck.success) {
    errors.push(`[Error schema] Zod ApiErrorEnvelopeSchema 校验样例失败: ${sampleErrCheck.error.message}`);
  }

  // 5. 校验 src/contracts/** 禁用 z.any()
  const contractsDir = path.join(rootDir, "src", "contracts");
  const contractFiles = fs
    .readdirSync(contractsDir)
    .filter((f) => f.endsWith(".ts"));
  for (const file of contractFiles) {
    const src = fs.readFileSync(path.join(contractsDir, file), "utf8");
    if (/\bz\.any\s*\(/.test(src)) {
      errors.push(`[strictness] src/contracts/${file} 禁止使用 z.any()`);
    }
    if (/\bz\.record\s*\(\s*z\.string\(\)\s*,\s*z\.unknown\(\)\s*\)/.test(src)) {
      errors.push(`[strictness] src/contracts/${file} 禁止使用无约束 z.record(z.string(), z.unknown())`);
    }
  }

  // 6. 校验 contracts/settings.json 全部顶层分区均已覆盖
  const settingsJson = JSON.parse(fs.readFileSync(settingsJsonPath, "utf8")) as Record<string, unknown>;
  const settingsTs = fs.readFileSync(path.join(contractsDir, "settings.ts"), "utf8");
  for (const section of Object.keys(settingsJson)) {
    if (!settingsTs.includes(`"${section}"`)) {
      errors.push(`[settings] src/contracts/settings.ts 缺失分区: ${section}`);
    }
  }

  const stats = getRegistryStats();
  // RC.4.1 新增站长正式交接 3 个 MFA 重绑/恢复码接口（180/210 -> 183/213）
  if (stats.uniquePaths !== 183 || stats.operations !== 213 || stats.uniqueOperationIds !== 213) {
    errors.push(
      `[stats] 数量不符合基线 183/213: paths=${stats.uniquePaths}, ops=${stats.operations}, opIds=${stats.uniqueOperationIds}`,
    );
  }

  if (errors.length > 0) {
    console.error(`契约校验失败（共 ${errors.length} 项）:`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[verify-contracts] PASS: ${stats.uniquePaths} paths / ${stats.operations} operations / ${stats.uniqueOperationIds} unique operationIds, ${Object.keys(settingsJson).length} settings sections, 0 conflicts, 0 z.any().`,
  );
}

main();
