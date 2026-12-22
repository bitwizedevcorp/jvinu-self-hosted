import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyResolvedTheme, readPreference, setPreference, THEME_KEY, THEME_SCRIPT } from "../app/lib/theme";

function browser(saved: string | null, darkSystem: boolean) {
  const localStorage = {
    getItem: vi.fn(() => saved),
    setItem: vi.fn((_key: string, value: string) => { saved = value; }),
  };
  const document = { documentElement: { setAttribute: vi.fn() }, querySelector: () => null };
  const matchMedia = () => ({ matches: darkSystem });
  vi.stubGlobal("document", document);
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("window", { matchMedia, dispatchEvent: vi.fn() });
  return { document, localStorage, matchMedia };
}

afterEach(() => vi.unstubAllGlobals());

describe("appearance", () => {
  it.each([
    [null, true, "light"],
    ["unknown", true, "light"],
    ["light", true, "light"],
    ["dark", false, "dark"],
    ["system", true, "dark"],
    ["system", false, "light"],
  ] as const)("resolves %s on a dark system (%s) before and after hydration", (saved, darkSystem, theme) => {
    const page = browser(saved, darkSystem);
    const setAttribute = page.document.documentElement.setAttribute;
    runInNewContext(THEME_SCRIPT, page);
    expect(setAttribute).toHaveBeenCalledWith("data-theme", theme);
    setAttribute.mockClear();
    applyResolvedTheme();
    expect(setAttribute).toHaveBeenCalledWith("data-theme", theme);
  });

  it("remembers Auto separately from the daylight default", () => {
    const page = browser(null, true);
    expect(readPreference()).toBe("light");
    setPreference("system");
    expect(page.localStorage.setItem).toHaveBeenCalledWith(THEME_KEY, "system");
    expect(readPreference()).toBe("system");
    expect(page.document.documentElement.setAttribute).toHaveBeenCalledWith("data-theme", "dark");
    setPreference("light");
    expect(readPreference()).toBe("light");
    expect(page.document.documentElement.setAttribute).toHaveBeenLastCalledWith("data-theme", "light");
  });
});
