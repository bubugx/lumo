import { expect, test, vi } from "vitest";

const { invoke, listen } = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "pet" }) }));
vi.mock("../src/lib/desktop-surface", () => ({ isLumoDesktop: () => true }));

test("native language changes affect only the current shell and ignore stale system replies", async () => {
  const window = new EventTarget();
  const documentElement = { lang: "en" };
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", { documentElement });
  vi.stubGlobal("navigator", { languages: ["en-US"] });
  vi.stubGlobal("localStorage", { getItem: () => "en" });
  listen.mockResolvedValue(() => {});
  const saved = { preference: "zh-CN", systemLanguage: "en-US", revision: 1 };
  invoke.mockResolvedValueOnce(saved);
  try {
    const { getLocale, initializeLocale, setLanguagePreference } = await import("../src/lib/i18n");
    await initializeLocale();
    expect(listen).toHaveBeenCalledWith("lumo-language-changed", expect.any(Function), {
      target: "pet",
    });
    expect(invoke).toHaveBeenCalledWith("get_app_language");
    expect(getLocale()).toBe("zh-CN");
    expect(documentElement.lang).toBe("zh-CN");

    let respondToFocus!: (state: typeof saved) => void;
    invoke.mockReturnValueOnce(new Promise((resolve) => (respondToFocus = resolve)));
    window.dispatchEvent(new Event("focus"));
    invoke.mockResolvedValueOnce({ ...saved, preference: "en", revision: 2 });
    await setLanguagePreference("en");
    respondToFocus(saved);
    await Promise.resolve();
    expect(documentElement.lang).toBe("en");

    invoke.mockResolvedValueOnce({ ...saved, preference: "system", revision: 3 });
    await setLanguagePreference("system");
    invoke.mockResolvedValueOnce({
      preference: "system",
      systemLanguage: "zh-HK",
      revision: 4,
    });
    window.dispatchEvent(new Event("languagechange"));
    expect(invoke).toHaveBeenLastCalledWith("get_app_language");
    await Promise.resolve();
    expect(documentElement.lang).toBe("zh-CN");
  } finally {
    vi.unstubAllGlobals();
  }
});
