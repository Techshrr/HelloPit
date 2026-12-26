export const APPEARANCE_STORAGE_KEY = "openforum_appearance";

export const THEME_OPTIONS = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEME_OPTIONS)[number];

export const ACCENT_OPTIONS = ["slate", "indigo", "emerald", "amber"] as const;
export type AccentPreference = (typeof ACCENT_OPTIONS)[number];

export const FONT_SIZE_OPTIONS = ["sm", "md", "lg"] as const;
export type FontSizePreference = (typeof FONT_SIZE_OPTIONS)[number];

export const WIDTH_OPTIONS = ["compact", "default", "wide"] as const;
export type WidthPreference = (typeof WIDTH_OPTIONS)[number];

export interface AppearancePreferences {
  theme: ThemePreference;
  accent: AccentPreference;
  fontSize: FontSizePreference;
  width: WidthPreference;
}

export const DEFAULT_APPEARANCE: Readonly<AppearancePreferences> = Object.freeze({
  theme: "system",
  accent: "slate",
  fontSize: "md",
  width: "default",
});

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function isAllowed<T extends readonly string[]>(
  allowed: T,
  value: unknown,
): value is T[number] {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

/**
 * 严格白名单解析外观偏好。
 * - 任何非法类型、损坏 JSON、越界枚举、原型链属性或多余键均安全回退默认值。
 */
export function parseAppearance(raw: unknown): AppearancePreferences {
  if (raw === null || raw === undefined) {
    return { ...DEFAULT_APPEARANCE };
  }

  let candidate: unknown = raw;
  if (typeof raw === "string") {
    if (raw.length > 1024) {
      return { ...DEFAULT_APPEARANCE };
    }
    try {
      candidate = JSON.parse(raw) as unknown;
    } catch {
      return { ...DEFAULT_APPEARANCE };
    }
  }

  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { ...DEFAULT_APPEARANCE };
  }

  const record = candidate as Record<string, unknown>;
  const hasOwn = (key: string) => Object.prototype.hasOwnProperty.call(record, key);

  const theme = hasOwn("theme") && isAllowed(THEME_OPTIONS, record.theme)
    ? record.theme
    : DEFAULT_APPEARANCE.theme;
  const accent = hasOwn("accent") && isAllowed(ACCENT_OPTIONS, record.accent)
    ? record.accent
    : DEFAULT_APPEARANCE.accent;
  const fontSize = hasOwn("fontSize") && isAllowed(FONT_SIZE_OPTIONS, record.fontSize)
    ? record.fontSize
    : DEFAULT_APPEARANCE.fontSize;
  const width = hasOwn("width") && isAllowed(WIDTH_OPTIONS, record.width)
    ? record.width
    : DEFAULT_APPEARANCE.width;

  return { theme, accent, fontSize, width };
}

export function serializeAppearance(prefs: AppearancePreferences): string {
  const safe = parseAppearance(prefs);
  return JSON.stringify({
    theme: safe.theme,
    accent: safe.accent,
    fontSize: safe.fontSize,
    width: safe.width,
  });
}

export function resolveEffectiveTheme(
  theme: ThemePreference,
  prefersDark: boolean,
): "light" | "dark" {
  if (theme === "dark") return "dark";
  if (theme === "light") return "light";
  return prefersDark ? "dark" : "light";
}

export function getSafeLocalStorage(
  explicit?: StorageLike | null,
): StorageLike | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readAppearanceFromStorage(
  storage?: StorageLike | null,
): AppearancePreferences {
  const target = getSafeLocalStorage(storage);
  if (!target) {
    return { ...DEFAULT_APPEARANCE };
  }
  try {
    const raw = target.getItem(APPEARANCE_STORAGE_KEY);
    return parseAppearance(raw);
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function writeAppearanceToStorage(
  prefs: AppearancePreferences,
  storage?: StorageLike | null,
): boolean {
  const target = getSafeLocalStorage(storage);
  if (!target) {
    return false;
  }
  try {
    target.setItem(APPEARANCE_STORAGE_KEY, serializeAppearance(prefs));
    return true;
  } catch {
    return false;
  }
}

export function applyAppearanceToDocument(
  prefs: AppearancePreferences,
  doc?: Document,
  prefersDark?: boolean,
): "light" | "dark" {
  const safe = parseAppearance(prefs);
  const dark =
    prefersDark ??
    (typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false);
  const effectiveTheme = resolveEffectiveTheme(safe.theme, dark);

  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (targetDoc?.documentElement) {
    const root = targetDoc.documentElement;
    root.dataset.theme = effectiveTheme;
    root.dataset.themePref = safe.theme;
    root.dataset.accent = safe.accent;
    root.dataset.fontSize = safe.fontSize;
    root.dataset.width = safe.width;
  }
  return effectiveTheme;
}

/**
 * 首屏防白屏内联脚本（注入 <head> 并绑定 CSP nonce）。
 * 严禁抛错；严格按白名单解析 localStorage.openforum_appearance；system 跟随 matchMedia。
 */
export const APPEARANCE_INIT_SCRIPT = `(function(){try{var d=document.documentElement;var t={system:1,light:1,dark:1};var a={slate:1,indigo:1,emerald:1,amber:1};var f={sm:1,md:1,lg:1};var w={compact:1,default:1,wide:1};var p={theme:"system",accent:"slate",fontSize:"md",width:"default"};try{var raw=window.localStorage&&window.localStorage.getItem(${JSON.stringify(APPEARANCE_STORAGE_KEY)});if(raw&&raw.length<=1024){var o=JSON.parse(raw);if(o&&typeof o==="object"&&!Array.isArray(o)){if(Object.prototype.hasOwnProperty.call(o,"theme")&&t[o.theme])p.theme=o.theme;if(Object.prototype.hasOwnProperty.call(o,"accent")&&a[o.accent])p.accent=o.accent;if(Object.prototype.hasOwnProperty.call(o,"fontSize")&&f[o.fontSize])p.fontSize=o.fontSize;if(Object.prototype.hasOwnProperty.call(o,"width")&&w[o.width])p.width=o.width;}}}catch(_){}var dark=false;try{dark=window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;}catch(_){}var eff=p.theme==="dark"?"dark":p.theme==="light"?"light":(dark?"dark":"light");d.dataset.theme=eff;d.dataset.themePref=p.theme;d.dataset.accent=p.accent;d.dataset.fontSize=p.fontSize;d.dataset.width=p.width;}catch(_){}})();`;

export const ACCENT_META: ReadonlyArray<{
  value: AccentPreference;
  label: string;
  swatchLight: string;
  swatchDark: string;
}> = [
  { value: "slate", label: "石板", swatchLight: "#334155", swatchDark: "#c4d4e9" },
  { value: "indigo", label: "靛蓝", swatchLight: "#4338ca", swatchDark: "#b9b7ff" },
  { value: "emerald", label: "松绿", swatchLight: "#066347", swatchDark: "#76d2aa" },
  { value: "amber", label: "琥珀", swatchLight: "#8b490c", swatchDark: "#ffd190" },
];

export const THEME_META: ReadonlyArray<{
  value: ThemePreference;
  label: string;
}> = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

export const FONT_SIZE_META: ReadonlyArray<{
  value: FontSizePreference;
  label: string;
  px: string;
}> = [
  { value: "sm", label: "小", px: "15px" },
  { value: "md", label: "标准", px: "16px" },
  { value: "lg", label: "大", px: "18px" },
];

export const WIDTH_META: ReadonlyArray<{
  value: WidthPreference;
  label: string;
  px: string;
}> = [
  { value: "compact", label: "紧凑", px: "1060px" },
  { value: "default", label: "标准", px: "1240px" },
  { value: "wide", label: "宽屏", px: "1460px" },
];
