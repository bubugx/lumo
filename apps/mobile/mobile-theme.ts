import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SystemUI from "expo-system-ui";
import { Alert, Platform, StyleSheet, useColorScheme } from "react-native";
import { palette } from "@lumo/design-tokens";
import { connectionMessage, localize } from "./mobile-copy";

type Scheme = "light" | "dark";
export type ThemePreference = Scheme | "system";

const web = Platform.OS === "web";
const storageKey = "lumo.mobile.theme";

const lightColors = {
  ...palette,
  accent: palette.brand,
  onAccent: "#ffffff",
  onStrong: "#ffffff",
  inputBorder: "#adadad",
  shadow: "#272727",
  scrim: "#24182b50",
  softScrim: "#24182b3d",
  subtleScrim: "#00000018",
  glassBorder: "#dedfe580",
  floatingBorder: "#dcd7e6",
  composerGlass: "#ffffffb8",
  quietGlass: "#ffffff90",
  ambientGlass: "#ffffffb0",
  cardGlass: "#ffffffc0",
  glassGradient: ["#fffffff5", "#fbfaffed", "#f3eefae6"] as const,
  annotation: "#f8e4b9",
  annotationSelection: "#f5db9f",
  redaction: "#e4e4e4",
};

type Colors = {
  [K in keyof typeof lightColors]: K extends "glassGradient"
    ? readonly [string, string, string]
    : string;
};
const darkColors: Colors = {
  surface: "#242329",
  canvas: "#1c1b21",
  rail: "#18171d",
  hover: "#302e37",
  border: "#393742",
  inputBorder: "#666273",
  text: "#f0eef4",
  secondary: "#c5c0cf",
  muted: "#aaa4b6",
  strong: "#ede9f5",
  onStrong: "#242329",
  messageLink: "#92c2ff",
  brand: "#c4b5f5",
  accent: "#c4b5f5",
  onAccent: "#261d3d",
  brandSoft: "#373046",
  mint: "#92ceb0",
  mintSoft: "#253a34",
  warning: "#e6bf82",
  danger: "#f1a19b",
  shadow: "#08070c",
  scrim: "#08070db3",
  softScrim: "#08070d8c",
  subtleScrim: "#08070d66",
  glassBorder: "#56526280",
  floatingBorder: "#514d5c",
  composerGlass: "#2d2a34e8",
  quietGlass: "#2d2a34b8",
  ambientGlass: "#292731de",
  cardGlass: "#2d2a34ec",
  glassGradient: ["#2e2b36f5", "#282630ed", "#332b42e6"],
  annotation: "#4e3c25",
  annotationSelection: "#624b2c",
  redaction: "#494653",
};

export const darkCodeColors: typeof import("@lumo/ui/code-highlight").codeColors = {
  comment: "#a6aebc",
  keyword: "#d3a4eb",
  string: "#9bd3a9",
  number: "#f0ac88",
  name: "#9cc7f5",
  property: "#e9c17c",
  removed: "#f1abae",
};

const themes = {
  light: {
    colors: lightColors as Colors,
    nav: {
      text: "#201d26",
      secondary: "#615c6b",
      accent: "#59448c",
      selected: "#ede8f8",
      grouped: "#f5f4f8",
      separator: "#e8e5ed",
      destructive: "#a82b3c",
    },
  },
  dark: {
    colors: darkColors,
    nav: {
      text: darkColors.text,
      secondary: darkColors.secondary,
      accent: darkColors.accent,
      selected: darkColors.brandSoft,
      grouped: "#292731",
      separator: darkColors.border,
      destructive: darkColors.danger,
    },
  },
};

type Theme = (typeof themes)[Scheme];
type ThemeContext = Theme & {
  scheme: Scheme;
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
};

export const MobileTheme = createContext<ThemeContext>({
  ...themes.light,
  scheme: "light",
  preference: "system",
  setPreference: () => {},
});

export function useMobileTheme() {
  return useContext(MobileTheme);
}

/** Each palette has one set of styles shared by all mounted messages and panels. */
export function createThemedStyles<T extends StyleSheet.NamedStyles<T>>(
  create: (theme: Theme) => T & StyleSheet.NamedStyles<Record<string, unknown>>,
) {
  const styles = {
    light: StyleSheet.create(create(themes.light)),
    dark: StyleSheet.create(create(themes.dark)),
  };
  return function useThemedStyles() {
    return styles[useMobileTheme().scheme];
  };
}

function parsePreference(value: string | null): ThemePreference {
  return value === "dark" || value === "light" ? value : "system";
}

export function useMobileThemeLifecycle() {
  const system = useColorScheme();
  const [ready, setReady] = useState(web);
  const [preference, updatePreference] = useState<ThemePreference>(() => {
    if (web) {
      try {
        return parsePreference(window.localStorage.getItem(storageKey));
      } catch {
        return "system";
      }
    }
    return "system";
  });
  const pending = useRef(Promise.resolve());
  const selected = useRef(preference);
  const setPreference = useCallback((value: ThemePreference) => {
    selected.current = value;
    updatePreference(value);
    const save = () => {
      if (web) window.localStorage.setItem(storageKey, value);
      else return AsyncStorage.setItem(storageKey, value);
    };
    const onFailure = () => {
      if (selected.current === value)
        warn(
          localize(
            "无法保存外观设置，请重试。",
            "Could not save the appearance preference. Try again.",
          ),
        );
    };
    if (web) {
      try {
        save();
      } catch {
        onFailure();
      }
    } else {
      pending.current = pending.current.then(save).catch(onFailure);
    }
  }, []);

  useEffect(() => {
    if (web) {
      const update = (event: StorageEvent) => {
        if (event.key !== storageKey && event.key !== null) return;
        selected.current = parsePreference(event.newValue);
        updatePreference(selected.current);
      };
      window.addEventListener("storage", update);
      return () => window.removeEventListener("storage", update);
    }
    let mounted = true;
    void AsyncStorage.getItem(storageKey)
      .then((value) => {
        if (mounted) {
          selected.current = parsePreference(value);
          updatePreference(selected.current);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setReady(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const scheme = preference === "system" ? (system === "dark" ? "dark" : "light") : preference;
  const theme = useMemo(
    () => ({ ...themes[scheme], scheme, preference, setPreference }),
    [scheme, preference, setPreference],
  );
  useLayoutEffect(() => {
    const { colors } = themes[scheme];
    if (!web) {
      void SystemUI.setBackgroundColorAsync(colors.canvas).catch(() => {});
      return;
    }

    const root = document.documentElement;
    root.style.colorScheme = scheme;
    root.style.backgroundColor = colors.canvas;
    document.body.style.backgroundColor = colors.canvas;
    // Shared web Mermaid styles also apply inside React Native Web portals.
    for (const [name, color] of Object.entries({
      surface: colors.surface,
      soft: colors.canvas,
      border: colors.border,
      text: colors.text,
      subtle: colors.muted,
      "accent-soft": colors.brandSoft,
    }))
      root.style.setProperty(`--${name}`, color);
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.append(meta);
    }
    meta.content = colors.canvas;
  }, [scheme]);

  return { ready, theme };
}

export const warn = (message: string) => {
  const display = connectionMessage(message);
  if (web) window.alert(display);
  else Alert.alert("Lumo", display);
};
