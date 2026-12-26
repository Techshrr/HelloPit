import fs from "node:fs";
import path from "node:path";
import {
  AllSettingsSchema,
  type AllSettings,
  type SettingsSection,
} from "@/contracts/settings";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

let cachedDefaults: Readonly<AllSettings> | null = null;

/**
 * 读取并经 Zod 校验后深度冻结 `contracts/settings.json` 默认站点配置。
 */
export function loadDefaultSettings(
  customPath?: string,
): Readonly<AllSettings> {
  if (cachedDefaults && !customPath) {
    return cachedDefaults;
  }
  const filePath =
    customPath ?? path.join(process.cwd(), "contracts", "settings.json");
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  const parsed = AllSettingsSchema.parse(raw);
  const frozen = deepFreeze(parsed);
  if (!customPath) {
    cachedDefaults = frozen;
  }
  return frozen;
}

export function getDefaultSection<K extends SettingsSection>(
  section: K,
): Readonly<AllSettings[K]> {
  return loadDefaultSettings()[section];
}

export function cloneValue<T>(value: T): T {
  return structuredClone(value);
}
