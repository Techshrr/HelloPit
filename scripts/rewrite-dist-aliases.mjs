#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const distArg = process.argv[2];
if (!distArg) {
  console.error("[rewrite-dist-aliases] 用法: node scripts/rewrite-dist-aliases.mjs <distDir>");
  process.exit(1);
}

const distRoot = path.resolve(process.cwd(), distArg);
const srcRoot = path.join(distRoot, "src");
if (!fs.existsSync(distRoot)) {
  console.error(`[rewrite-dist-aliases] 目录不存在: ${distRoot}`);
  process.exit(1);
}

// 标记独立产物目录为 ESM，避免根 package.json 无 "type": "module" 时被 Node 当作 CJS 解析
fs.writeFileSync(path.join(distRoot, "package.json"), '{\n  "type": "module"\n}\n', "utf8");

function collectJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

function toPosixRelative(fromDir, targetPath) {
  let rel = path.relative(fromDir, targetPath).split(path.sep).join("/");
  if (!rel.startsWith(".") && !rel.startsWith("/")) {
    rel = `./${rel}`;
  }
  return rel;
}

function resolveCandidateFile(basePath) {
  const candidates = [
    basePath,
    `${basePath}.js`,
    path.join(basePath, "index.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function hasKnownExtension(spec) {
  return /\.(?:js|mjs|cjs|json)$/.test(spec);
}

const files = collectJsFiles(distRoot);
// 匹配 ESM 静态 import/export from 以及动态 import(...)
const specifierPatterns = [
  /(\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?)(["'])([^"']+)\2/g,
  /(\bimport\s*\(\s*)(["'])([^"']+)\2(\s*\))/g,
];

const missing = [];
let rewrittenFiles = 0;
let rewrittenRefs = 0;

function rewriteSpecifier(spec, file, fileDir) {
  if (spec.startsWith("@/")) {
    const subpath = spec.slice(2);
    const resolved = resolveCandidateFile(path.join(srcRoot, subpath));
    if (!resolved) {
      missing.push({ file: path.relative(process.cwd(), file), specifier: spec });
      return null;
    }
    return toPosixRelative(fileDir, resolved);
  }

  if (spec.startsWith("./") || spec.startsWith("../")) {
    if (hasKnownExtension(spec)) {
      const target = path.resolve(fileDir, spec);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        missing.push({ file: path.relative(process.cwd(), file), specifier: spec });
        return null;
      }
      return null;
    }
    const resolved = resolveCandidateFile(path.resolve(fileDir, spec));
    if (!resolved) {
      missing.push({ file: path.relative(process.cwd(), file), specifier: spec });
      return null;
    }
    return toPosixRelative(fileDir, resolved);
  }

  return null;
}

for (const file of files) {
  const original = fs.readFileSync(file, "utf8");
  const fileDir = path.dirname(file);
  let updated = original;
  let changed = false;

  // 处理 static import / export ... from
  updated = updated.replace(specifierPatterns[0], (match, prefix, quote, spec) => {
    const next = rewriteSpecifier(spec, file, fileDir);
    if (!next) return match;
    changed = true;
    rewrittenRefs += 1;
    return `${prefix}${quote}${next}${quote}`;
  });

  // 处理动态 import("...")
  updated = updated.replace(specifierPatterns[1], (match, prefix, quote, spec, suffix) => {
    const next = rewriteSpecifier(spec, file, fileDir);
    if (!next) return match;
    changed = true;
    rewrittenRefs += 1;
    return `${prefix}${quote}${next}${quote}${suffix}`;
  });

  if (changed) {
    fs.writeFileSync(file, updated, "utf8");
    rewrittenFiles += 1;
  }
}

if (missing.length > 0) {
  console.error("[rewrite-dist-aliases] 发现无法解析的本地模块引用：");
  for (const item of missing) {
    console.error(`  - ${item.file} -> ${item.specifier}`);
  }
  process.exit(1);
}

console.log(
  `[rewrite-dist-aliases] OK (${distArg}): 扫描 ${files.length} 个文件，重写 ${rewrittenFiles} 个文件中的 ${rewrittenRefs} 处 ESM 引用。`,
);
