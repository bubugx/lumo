import { afterEach, expect, it, vi } from "vitest";

vi.mock("../src/lib/bridge", () => ({ desktop: false, call: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(), listen: vi.fn() }));
import {
  applyTheme,
  defaultTheme,
  initializeTheme,
  normalizeTheme,
  useTheme,
} from "../src/lib/theme";

afterEach(() => vi.unstubAllGlobals());

it("ignores the removed motion preference while preserving theme settings", () => {
  const legacy = {
    mode: "custom" as const,
    base: "dark" as const,
    accent: "#347fa0",
    motion: "reduce",
  };
  expect(normalizeTheme(legacy)).toEqual({ mode: "custom", base: "dark", accent: "#347fa0" });
  expect(normalizeTheme(null)).not.toHaveProperty("motion");
});

it("clears a stale application motion override when applying the theme", () => {
  const root = { dataset: { motion: "reduce" }, style: { setProperty: vi.fn() } };
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  applyTheme(defaultTheme);
  expect(root.dataset).not.toHaveProperty("motion");
  expect(root.dataset).toHaveProperty("theme", "light");
});

it("drops legacy motion from cross-window updates and later saves without losing colors", () => {
  const root = { dataset: { motion: "reduce" }, style: { setProperty: vi.fn() } };
  const target = new EventTarget();
  const setItem = vi.fn();
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", target);
  vi.stubGlobal("localStorage", { setItem });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn() }));
  initializeTheme();
  target.dispatchEvent(
    Object.assign(new Event("storage"), {
      key: "lumo.appearance",
      newValue: JSON.stringify({
        mode: "custom",
        base: "dark",
        accent: "#347fa0",
        motion: "reduce",
      }),
    }),
  );
  expect(useTheme.getState().settings).toEqual({ mode: "custom", base: "dark", accent: "#347fa0" });
  useTheme.getState().set({ accent: "#b25f7c" });
  expect(setItem).toHaveBeenLastCalledWith(
    "lumo.appearance",
    JSON.stringify({ mode: "custom", base: "dark", accent: "#b25f7c" }),
  );
  expect(root.dataset).not.toHaveProperty("motion");
  expect(root.dataset).toHaveProperty("theme", "dark");
});
