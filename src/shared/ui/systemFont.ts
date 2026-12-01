import { useSyncExternalStore } from "react";
import { readStorage, STORAGE_KEYS } from "../storage/storage";

export const SYSTEM_FONT_CLASS = "use-system-font";

function readSystemFont(): boolean {
  return readStorage(STORAGE_KEYS.systemFont) === "1";
}

function applySystemFont(enabled: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle(SYSTEM_FONT_CLASS, enabled);
}

let current = readSystemFont();
let initialized = false;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

/** Sync root class and subscribe to cross-tab updates for the system font toggle. */
export function initSystemFont(): void {
  current = readSystemFont();
  applySystemFont(current);
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEYS.systemFont && event.key !== null) return;
    const next = readSystemFont();
    if (next === current) return;
    current = next;
    applySystemFont(current);
    emit();
  });
}

export function getSystemFont(): boolean {
  return current;
}

/** Toggle system default UI font stack; retains in-memory state if storage writes fail. */
export function setSystemFont(enabled: boolean): boolean {
  current = enabled;
  applySystemFont(enabled);
  let saved = true;
  try {
    localStorage.setItem(STORAGE_KEYS.systemFont, enabled ? "1" : "0");
  } catch {
    saved = false;
  }
  emit();
  return saved;
}

export function useSystemFont(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    () => current,
    () => current,
  );
}
