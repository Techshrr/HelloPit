"use client";

import * as React from "react";
import {
  DEFAULT_APPEARANCE,
  applyAppearanceToDocument,
  readAppearanceFromStorage,
  resolveEffectiveTheme,
  writeAppearanceToStorage,
  type AppearancePreferences,
} from "./preferences-bridge";

const APPEARANCE_CHANGE_EVENT = "openforum:appearance-change";

interface AppearanceContextValue {
  prefs: AppearancePreferences;
  effectiveTheme: "light" | "dark";
  storageAvailable: boolean;
  modalOpen: boolean;
  setModalOpen: (open: boolean) => void;
  updatePrefs: (patch: Partial<AppearancePreferences>) => void;
  toggleQuickTheme: () => void;
  resetPrefs: () => void;
}

const AppearanceContext = React.createContext<AppearanceContextValue | null>(null);

let cachedRawKey = "";
let cachedPrefs: AppearancePreferences = { ...DEFAULT_APPEARANCE };

function subscribeAppearance(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = () => callback();
  const onStorage = (e: StorageEvent) => {
    if (e.key === "openforum_appearance" || e.key === null) callback();
  };
  const mql =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
  const onScheme = () => {
    applyAppearanceToDocument(readAppearanceFromStorage());
    callback();
  };

  window.addEventListener(APPEARANCE_CHANGE_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  mql?.addEventListener?.("change", onScheme);
  return () => {
    window.removeEventListener(APPEARANCE_CHANGE_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
    mql?.removeEventListener?.("change", onScheme);
  };
}

function getAppearanceSnapshot(): AppearancePreferences {
  const next = readAppearanceFromStorage();
  const key = `${next.theme}|${next.accent}|${next.fontSize}|${next.width}`;
  if (key !== cachedRawKey) {
    cachedRawKey = key;
    cachedPrefs = next;
  }
  return cachedPrefs;
}

function getServerAppearanceSnapshot(): AppearancePreferences {
  return DEFAULT_APPEARANCE;
}

function subscribeMediaDark(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  mql.addEventListener?.("change", callback);
  return () => mql.removeEventListener?.("change", callback);
}

function getMediaDarkSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function getServerMediaDarkSnapshot(): boolean {
  return false;
}

function checkStorageWritable(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const testKey = "__of_storage_probe__";
    window.localStorage.setItem(testKey, "1");
    window.localStorage.removeItem(testKey);
    return true;
  } catch {
    return false;
  }
}

export function AppearanceProvider({ children }: { children: React.ReactNode }) {
  const storedPrefs = React.useSyncExternalStore(
    subscribeAppearance,
    getAppearanceSnapshot,
    getServerAppearanceSnapshot,
  );
  const prefersDark = React.useSyncExternalStore(
    subscribeMediaDark,
    getMediaDarkSnapshot,
    getServerMediaDarkSnapshot,
  );

  // 当 localStorage 被禁用或无痕模式拒写时，仍支持会话内内存切换
  const [memoryPrefs, setMemoryPrefs] = React.useState<AppearancePreferences | null>(null);
  const [storageWritable, setStorageWritable] = React.useState(true);
  const [modalOpen, setModalOpen] = React.useState(false);

  const prefs = memoryPrefs ?? storedPrefs;
  const effectiveTheme = resolveEffectiveTheme(prefs.theme, prefersDark);

  const commitPrefs = React.useCallback((next: AppearancePreferences) => {
    const persisted = writeAppearanceToStorage(next);
    setStorageWritable(persisted && checkStorageWritable());
    if (persisted) {
      setMemoryPrefs(null);
      cachedRawKey = `${next.theme}|${next.accent}|${next.fontSize}|${next.width}`;
      cachedPrefs = next;
    } else {
      setMemoryPrefs(next);
    }
    applyAppearanceToDocument(next);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(APPEARANCE_CHANGE_EVENT));
    }
  }, []);

  const updatePrefs = React.useCallback(
    (patch: Partial<AppearancePreferences>) => {
      commitPrefs({ ...prefs, ...patch });
    },
    [commitPrefs, prefs],
  );

  const toggleQuickTheme = React.useCallback(() => {
    const nextTheme = effectiveTheme === "dark" ? "light" : "dark";
    commitPrefs({ ...prefs, theme: nextTheme });
  }, [commitPrefs, effectiveTheme, prefs]);

  const resetPrefs = React.useCallback(() => {
    commitPrefs({ ...DEFAULT_APPEARANCE });
  }, [commitPrefs]);

  const value = React.useMemo<AppearanceContextValue>(
    () => ({
      prefs,
      effectiveTheme,
      storageAvailable: storageWritable,
      modalOpen,
      setModalOpen,
      updatePrefs,
      toggleQuickTheme,
      resetPrefs,
    }),
    [prefs, effectiveTheme, storageWritable, modalOpen, updatePrefs, toggleQuickTheme, resetPrefs],
  );

  return (
    <AppearanceContext.Provider value={value}>
      {children}
    </AppearanceContext.Provider>
  );
}

export function useAppearance(): AppearanceContextValue {
  const ctx = React.useContext(AppearanceContext);
  if (!ctx) {
    return {
      prefs: DEFAULT_APPEARANCE,
      effectiveTheme: "light",
      storageAvailable: true,
      modalOpen: false,
      setModalOpen: () => {},
      updatePrefs: () => {},
      toggleQuickTheme: () => {},
      resetPrefs: () => {},
    };
  }
  return ctx;
}
