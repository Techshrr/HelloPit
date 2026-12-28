import type { Page } from "@playwright/test";

export interface ErrorCollector {
  consoleErrors: string[];
  pageErrors: string[];
  serverErrors: string[];
  assertClean: (contextLabel: string) => void;
  reset: () => void;
}

export function attachErrorCollector(page: Page): ErrorCollector {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });

  page.on("pageerror", (err) => {
    pageErrors.push(err.message || String(err));
  });

  page.on("response", (res) => {
    if (res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.url()}`);
    }
  });

  return {
    consoleErrors,
    pageErrors,
    serverErrors,
    reset() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
      serverErrors.length = 0;
    },
    assertClean(contextLabel: string) {
      const issues: string[] = [];
      if (consoleErrors.length > 0) {
        issues.push(`console.error(${consoleErrors.length}): ${consoleErrors.join(" | ")}`);
      }
      if (pageErrors.length > 0) {
        issues.push(`pageerror(${pageErrors.length}): ${pageErrors.join(" | ")}`);
      }
      if (serverErrors.length > 0) {
        issues.push(`>=500(${serverErrors.length}): ${serverErrors.join(" | ")}`);
      }
      if (issues.length > 0) {
        throw new Error(`[${contextLabel}] 检测到运行时异常 -> ${issues.join(" ; ")}`);
      }
    },
  };
}
