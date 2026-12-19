import { create } from "zustand";
import { desktop, call } from "./bridge";
import { emit, listen } from "@tauri-apps/api/event";

export type ThemeMode = "light" | "dark" | "system" | "custom";
export type ThemeBase = "light" | "dark" | "system";
export interface ThemeSettings {
  mode: ThemeMode;
  base: ThemeBase;
  accent: string;
}
export const defaultTheme: ThemeSettings = {
  mode: "system",
  base: "system",
  accent: "#7769b2",
};
const key = "lumo.appearance";
export function normalizeTheme(value: Partial<ThemeSettings> | null): ThemeSettings {
  return {
    mode: ["light", "dark", "system", "custom"].includes(value?.mode || "")
      ? value!.mode!
      : defaultTheme.mode,
    base: ["light", "dark", "system"].includes(value?.base || "")
      ? value!.base!
      : defaultTheme.base,
    accent: /^#[0-9a-f]{6}$/i.test(value?.accent || "") ? value!.accent! : defaultTheme.accent,
  };
}
export function resolveTheme(settings: ThemeSettings, darkSystem: boolean): "light" | "dark" {
  const base = settings.mode === "custom" ? settings.base : settings.mode;
  return base === "system" ? (darkSystem ? "dark" : "light") : base;
}
function readTheme(): ThemeSettings {
  try {
    return normalizeTheme(JSON.parse(localStorage.getItem(key) || "null"));
  } catch {
    return defaultTheme;
  }
}
export const useTheme = create<{
  settings: ThemeSettings;
  set: (patch: Partial<ThemeSettings>) => void;
}>((set, get) => ({
  settings: readTheme(),
  set(patch) {
    const settings = normalizeTheme({ ...get().settings, ...patch });
    set({ settings });
    localStorage.setItem(key, JSON.stringify(settings));
    applyTheme(settings);
    if (desktop) void emit("lumo-theme-changed", settings);
  },
}));
export function themeColors() {
  // Resolve CSS variables/color-mix to sRGB before passing colors to xterm.
  const probe = document.createElement("span");
  document.documentElement.appendChild(probe);
  const color = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const dark = document.documentElement.dataset.theme === "dark";
  const result = {
    background: color("--soft"),
    foreground: color("--text"),
    cursor: color("--text"),
    cursorAccent: color("--soft"),
    selectionBackground: color("--selection"),
    black: dark ? "#272a33" : "#32343b",
    brightBlack: dark ? "#a1a5b3" : "#626673",
    red: dark ? "#f28b82" : "#a82232",
    green: dark ? "#96ce9b" : "#247246",
    yellow: dark ? "#e6c384" : "#805c12",
    blue: dark ? "#9abbef" : "#285ca6",
    magenta: dark ? "#c5a4ee" : "#7545a0",
    cyan: dark ? "#7dcbd1" : "#176b78",
    white: dark ? "#d9dce5" : "#515560",
    brightWhite: dark ? "#ffffff" : "#272727",
    brightRed: dark ? "#ffaaa2" : "#b1253e",
    brightGreen: dark ? "#b0dfb4" : "#267e4c",
    brightYellow: dark ? "#f4d895" : "#896314",
    brightBlue: dark ? "#b7cfff" : "#305fba",
    brightMagenta: dark ? "#dec1ff" : "#8952b2",
    brightCyan: dark ? "#a0e1e5" : "#167685",
  };
  probe.remove();
  return result;
}
export function applyTheme(settings: ThemeSettings) {
  const scheme = resolveTheme(settings, matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  // Apply the palette atomically so surfaces never lag behind their text colors.
  root.dataset.themeUpdating = "true";
  root.dataset.theme = scheme;
  delete root.dataset.motion;
  root.dataset.customTheme = String(settings.mode === "custom");
  root.style.colorScheme = scheme;
  root.style.setProperty("--custom-accent", settings.accent);
  root.style.setProperty("--custom-on-accent", "#ffffff");
  void root.offsetHeight;
  delete root.dataset.themeUpdating;
  if (desktop && !new URLSearchParams(location.search).has("pet"))
    void call("set_app_theme", { dark: scheme === "dark" }).catch(() => {});
  window.dispatchEvent(new Event("lumo:theme-change"));
}
export function initializeTheme() {
  applyTheme(useTheme.getState().settings);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () =>
    applyTheme(useTheme.getState().settings),
  );
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", () =>
    applyTheme(useTheme.getState().settings),
  );
  const receive = (value: Partial<ThemeSettings> | null) => {
    const settings = normalizeTheme(value);
    useTheme.setState({ settings });
    localStorage.setItem(key, JSON.stringify(settings));
    applyTheme(settings);
  };
  window.addEventListener("storage", (e) => {
    if (e.key !== key) return;
    try {
      receive(JSON.parse(e.newValue || "null"));
    } catch {
      /* Keep current appearance. */
    }
  });
  if (desktop) void listen<ThemeSettings>("lumo-theme-changed", (e) => receive(e.payload));
}
