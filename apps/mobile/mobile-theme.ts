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
  // Keep mobile surfaces close to white. Blue is reserved for links.
  canvas: "#fcfcfc",
  rail: "#f9f9f9",
  hover: palette.canvas,
  border: "#ededed",
  secondary: "#565656",
  muted: "#666666",
  brand: palette.messageLink,
  brandSoft: "#f5f5f5",
  mintSoft: "#f0f6f3",
  accent: "#555555",
  onAccent: "#ffffff",
  onStrong: "#ffffff",
  fieldBorder: "#f0f0f0",
  inputBorder: "#858585",
  selection: palette.canvas,
  segmentedTrack: "#f5f5f5",
  shadow: "#272727",
  scrim: "#00000040",
  softScrim: "#00000030",
  subtleScrim: "#00000018",
  glassBorder: "#dedede80",
  floatingBorder: "#e7e7e7",
  composerGlass: "#ffffffb8",
  quietGlass: "#ffffff90",
  ambientGlass: "#ffffffb0",
  cardGlass: "#ffffffc0",
  menuGlass: "#fffffff0",
  annotation: "#f8e4b9",
  annotationSelection: "#f5db9f",
  redaction: "#e4e4e4",
};

type Colors = Record<keyof typeof lightColors, string>;
const darkColors: Colors = {
  surface: "#242424",
  canvas: "#202020",
  rail: "#1c1c1c",
  hover: "#303030",
  border: "#3c3c3c",
  fieldBorder: "#3c3c3c",
  inputBorder: "#919191",
  selection: "#383838",
  segmentedTrack: "#1c1c1c",
  text: "#eeeeee",
  secondary: "#c8c8c8",
  muted: "#a5a5a5",
  strong: "#e9e9e9",
  onStrong: "#202020",
  messageLink: "#8ac0ff",
  brand: "#8ac0ff",
  accent: "#e1e1e1",
  onAccent: "#202020",
  brandSoft: "#383838",
  mint: "#92ceb0",
  mintSoft: "#253a34",
  warning: "#e6bf82",
  danger: "#f1a19b",
  shadow: "#000000",
  scrim: "#000000b3",
  softScrim: "#0000008c",
  subtleScrim: "#00000066",
  glassBorder: "#55555580",
  floatingBorder: "#4b4b4b",
  composerGlass: "#2d2d2de8",
  quietGlass: "#2d2d2db8",
  ambientGlass: "#282828de",
  cardGlass: "#2d2d2dec",
  menuGlass: "#2c2c2cf0",
  annotation: "#4e3c25",
  annotationSelection: "#624b2c",
  redaction: "#484848",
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

function createTheme(colors: Colors) {
  return {
    colors,
    nav: {
      text: colors.text,
      secondary: colors.secondary,
      accent: colors.accent,
      selected: colors.selection,
      grouped: colors.hover,
      separator: colors.border,
      destructive: colors.danger,
    },
  };
}

const themes = {
  light: createTheme(lightColors),
  dark: createTheme(darkColors),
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
      hover: colors.hover,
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
