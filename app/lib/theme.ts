export type ThemePreference = "system" | "light" | "dark";

export const THEME_KEY = "jvinu-theme";
const EVENT = "jvinu-theme-change";
let sessionChoice: ThemePreference | undefined;

/**
 * Runs in <head> before first paint (see layout.tsx). Kept as a string so the
 * exact same logic resolves the theme on the server-rendered page and in React.
 */
export const THEME_SCRIPT = `(function(){try{var p=localStorage.getItem("${THEME_KEY}");var d=p==="dark"||(p==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.setAttribute("data-theme",d?"dark":"light")}catch(e){}})()`;

export function readPreference(): ThemePreference {
  if (sessionChoice) return sessionChoice;
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "system" || value === "dark" ? value : "light";
  } catch {
    return "light";
  }
}

function resolve(preference: ThemePreference): "light" | "dark" {
  if (preference !== "system") return preference;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyResolvedTheme(preference: ThemePreference = readPreference()) {
  const theme = resolve(preference);
  document.documentElement.setAttribute("data-theme", theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#111827" : "#eef8fc");
}

export function setPreference(preference: ThemePreference) {
  const commit = () => {
    try {
      localStorage.setItem(THEME_KEY, preference);
      sessionChoice = undefined;
    } catch {
      sessionChoice = preference;
    }
    applyResolvedTheme(preference);
    window.dispatchEvent(new Event(EVENT));
  };

  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Cross-fade the whole window where the browser supports it.
  if (!reduce && "startViewTransition" in document) {
    (document as Document & { startViewTransition: (cb: () => void) => unknown }).startViewTransition(commit);
  } else {
    commit();
  }
}

export function subscribe(callback: () => void) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  window.addEventListener(EVENT, callback);
  window.addEventListener("storage", callback);
  media.addEventListener("change", callback);
  return () => {
    window.removeEventListener(EVENT, callback);
    window.removeEventListener("storage", callback);
    media.removeEventListener("change", callback);
  };
}
