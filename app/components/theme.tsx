"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import {
  applyResolvedTheme,
  readPreference,
  setPreference,
  subscribe,
  type ThemePreference,
} from "../lib/theme";
import { DisplayIcon, MoonIcon, SunIcon } from "./icons";

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, readPreference, () => "light");
}

/** Keep the initial theme in sync with changes from other tabs and the OS. */
export function ThemeSync() {
  useLayoutEffect(() => {
    applyResolvedTheme();
    return subscribe(() => applyResolvedTheme());
  }, []);
  return null;
}

const OPTIONS: { value: ThemePreference; label: string; Icon: typeof SunIcon }[] = [
  { value: "light", label: "Light", Icon: SunIcon },
  { value: "system", label: "Auto", Icon: DisplayIcon },
  { value: "dark", label: "Dark", Icon: MoonIcon },
];

export function AppearanceControl({ compact = false }: { compact?: boolean }) {
  const preference = useThemePreference();
  return (
    <div role="radiogroup" aria-label="Appearance" className={`grid grid-cols-3 gap-0.5 rounded-full p-1 ${compact ? "bg-surface-raised/75 shadow-card backdrop-blur-md" : "bg-surface-sunken"}`}>
      {OPTIONS.map(({ value, label, Icon }) => {
        const active = preference === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            title={label}
            onClick={() => setPreference(value)}
            className={`spring flex items-center justify-center gap-1 rounded-full text-[12px] font-medium transition active:scale-[0.97] ${compact ? "size-8" : "py-1.5"} ${
              active ? "bg-surface-raised text-accent-strong shadow-sm dark:bg-accent-soft dark:ring-1 dark:ring-accent/40" : "text-ink-muted hover:text-ink"
            }`}
          >
            <Icon size={compact ? 17 : 13} className={active && value !== "system" ? "text-key" : undefined} />
            <span className={compact ? "sr-only" : undefined}>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
