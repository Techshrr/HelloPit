import { defineConfig, devices } from "@playwright/test";

const BASE_URL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
const USE_EXTERNAL_SERVER =
  process.env.E2E_EXTERNAL_SERVER === "1" || process.env.E2E_EXTERNAL_SERVER === "true";

const parsedBaseUrl = new URL(BASE_URL);
const SERVER_HOST = parsedBaseUrl.hostname || "127.0.0.1";
const SERVER_PORT =
  parsedBaseUrl.port || (parsedBaseUrl.protocol === "https:" ? "443" : "80");

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },
  ],
  webServer: USE_EXTERNAL_SERVER
    ? undefined
    : {
        command: "node .next/standalone/server.js",
        env: {
          HOSTNAME: SERVER_HOST,
          PORT: SERVER_PORT,
        },
        url: `${BASE_URL}/api/healthz`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
