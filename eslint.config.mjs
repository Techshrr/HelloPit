import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    "dist/**",
    "out/**",
    "node_modules/**",
    "history/**",
    "docs/**",
    "design/**",
    "qa/**",
    "playwright-report/**",
    "test-results/**",
    "artifacts/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
