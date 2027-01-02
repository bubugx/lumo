import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  Pressable as NativePressable,
  Platform,
  AccessibilityInfo,
  ActivityIndicator,
  StyleSheet,
  TextInput,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { BlurView } from "expo-blur";
import Ionicons from "./MobileIcon";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import { compactControl } from "./mobile-control-size";
import { localize } from "./mobile-copy";

export const webFieldOutlineReset = {
  outlineStyle: "none",
  outlineWidth: 0,
  boxShadow: "none",
} as unknown as TextStyle;

/** Keep compact controls tactile without changing their layout bounds. */
export function Pressable({ style, ...props }: React.ComponentProps<typeof NativePressable>) {
  return (
    <NativePressable
      {...props}
      style={(state) => [
        typeof style === "function" ? style(state) : style,
        state.pressed && { opacity: 0.65 },
        props.disabled && { opacity: 0.45 },
      ]}
    />
  );
}

export function ScrollLatestButton({
  bottom = 12,
  viewportBottom,
  onPress,
}: {
  bottom?: number;
  viewportBottom?: number;
  onPress: () => void;
}) {
  const styles = useMobileStyles();
  const { colors } = useMobileTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={localize("回到最新消息", "Jump to latest message")}
      style={[
        styles.scrollLatest,
        viewportBottom === undefined
          ? { bottom }
          : { top: viewportBottom - compactControl.targetSize - bottom, bottom: undefined },
      ]}
      onPress={onPress}
    >
      <View style={styles.scrollLatestFace} pointerEvents="none">
        <Ionicons name="arrow-down" size={17} color={colors.text} />
      </View>
    </Pressable>
  );
}
export function Glass({ children, style }: { children: React.ReactNode; style?: any }) {
  const styles = useMobileStyles();
  return <View style={[styles.glass, style]}>{children}</View>;
}

export function ThemedTextInput({
  variant = "unstyled",
  style,
  ...props
}: React.ComponentPropsWithRef<typeof TextInput> & { variant?: "inline" | "unstyled" }) {
  const { colors, scheme } = useMobileTheme();
  const s = useControlStyles();
  return (
    <TextInput
      keyboardAppearance={scheme}
      placeholderTextColor={colors.muted}
      underlineColorAndroid="transparent"
      {...props}
      style={[variant === "inline" && s.input, style]}
    />
  );
}

export function GlassMaterial({ composer = false }: { composer?: boolean } = {}) {
  const { colors, scheme } = useMobileTheme();
  const styles = useMobileStyles();
  const [appearance, setAppearance] = useState<"regular" | "opaque" | "contrast">("opaque");
  useEffect(() => {
    if (Platform.OS === "web") {
      const reduced = window.matchMedia(
        "(prefers-reduced-transparency: reduce), (prefers-reduced-motion: reduce)",
      );
      const contrast = window.matchMedia("(prefers-contrast: more), (forced-colors: active)");
      const blurSupported =
        CSS.supports("backdrop-filter", "blur(1px)") ||
        CSS.supports("-webkit-backdrop-filter", "blur(1px)");
      const update = () =>
        setAppearance(
          contrast.matches ? "contrast" : reduced.matches || !blurSupported ? "opaque" : "regular",
        );
      reduced.addEventListener("change", update);
      contrast.addEventListener("change", update);
      update();
      return () => {
        reduced.removeEventListener("change", update);
        contrast.removeEventListener("change", update);
      };
    }
    if (Platform.OS !== "ios") return;
    let current = true;
    const update = async () => {
      const [transparency, motion, contrast] = await Promise.all([
        AccessibilityInfo.isReduceTransparencyEnabled(),
        AccessibilityInfo.isReduceMotionEnabled(),
        AccessibilityInfo.isDarkerSystemColorsEnabled(),
      ]);
      if (current)
        setAppearance(contrast ? "contrast" : transparency || motion ? "opaque" : "regular");
    };
    const subscriptions = [
      AccessibilityInfo.addEventListener("reduceTransparencyChanged", update),
      AccessibilityInfo.addEventListener("reduceMotionChanged", update),
      AccessibilityInfo.addEventListener("darkerSystemColorsChanged", update),
    ];
    void update();
    return () => {
      current = false;
      subscriptions.forEach((subscription) => subscription.remove());
    };
  }, []);

  const translucent = appearance === "regular";
  return (
    <View
      accessible={false}
      pointerEvents="none"
      testID="mobile-glass-material"
      style={[
        StyleSheet.absoluteFill,
        translucent ? Platform.OS === "web" && styles.webGlassBlur : styles.opaqueGlass,
        translucent && { backgroundColor: composer ? colors.composerGlass : colors.menuGlass },
        appearance === "contrast" && styles.highContrastGlass,
      ]}
    >
      {translucent && Platform.OS === "ios" && (
        <BlurView intensity={56} tint={scheme} style={StyleSheet.absoluteFill} />
      )}
    </View>
  );
}
export function Action({
  title,
  accessibilityLabel = title,
  icon,
  iconOnly = false,
  onPress,
  secondary = false,
  destructive = false,
  disabled = false,
  muted = false,
  pending = false,
  plain = false,
  accent = false,
  variant = plain ? "quiet" : accent ? "accent" : secondary || destructive ? "default" : "primary",
  style,
}: {
  title: string;
  accessibilityLabel?: string;
  icon?: React.ComponentProps<typeof Ionicons>["name"];
  iconOnly?: boolean;
  onPress: () => void;
  secondary?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  muted?: boolean;
  plain?: boolean;
  accent?: boolean;
  pending?: boolean;
  variant?: "default" | "primary" | "quiet" | "accent";
  style?: React.ComponentProps<typeof NativePressable>["style"];
}) {
  const { colors } = useMobileTheme();
  const s = useControlStyles();
  const foreground =
    variant === "primary"
      ? colors.onStrong
      : variant === "accent"
        ? colors.onAccent
        : destructive
          ? colors.danger
          : secondary
            ? colors.accent
            : muted
              ? colors.secondary
              : colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ busy: pending, disabled: disabled || pending }}
      aria-busy={pending || undefined}
      disabled={disabled || pending}
      onPress={onPress}
      style={(state) => [s.actionTarget, typeof style === "function" ? style(state) : style]}
    >
      <View style={[s.actionFace, s[variant], iconOnly && s.iconOnly]}>
        {pending ? (
          <ActivityIndicator size={14} color={foreground} />
        ) : (
          icon && <Ionicons name={icon} size={14} color={foreground} />
        )}
        {!iconOnly && <Text style={[s.actionLabel, { color: foreground }]}>{title}</Text>}
      </View>
    </Pressable>
  );
}

export function ChoiceChip({
  label,
  accessibilityLabel = label,
  selected = false,
  role = "radio",
  disabled,
  onPress,
  style,
}: {
  label: string;
  accessibilityLabel?: string;
  selected?: boolean;
  role?: "radio" | "checkbox";
  disabled?: boolean;
  onPress: () => void;
  style?: React.ComponentProps<typeof NativePressable>["style"];
}) {
  const styles = useMobileStyles();
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={role}
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      disabled={disabled}
      hitSlop={{ top: compactControl.inset, bottom: compactControl.inset }}
      onPress={onPress}
      style={(state) => [
        styles.choice,
        selected && styles.choiceActive,
        typeof style === "function" ? style(state) : style,
      ]}
    >
      <Text style={styles.choiceText}>{label}</Text>
    </Pressable>
  );
}

export function SwitchFace({ value, fullSize }: { value: boolean; fullSize?: boolean }) {
  const styles = useMobileStyles();
  const s = useControlStyles();
  return (
    <View
      pointerEvents="none"
      style={[styles.switchTrack, fullSize && s.switchTrack, value && styles.switchEnabled]}
    >
      <View
        style={[styles.switchThumb, fullSize && s.switchThumb, value && styles.switchThumbEnabled]}
      />
    </View>
  );
}

export function ControlSwitch({
  accessibilityLabel,
  value,
  disabled,
  fullSize,
  onValueChange,
}: {
  accessibilityLabel: string;
  value: boolean;
  disabled?: boolean;
  fullSize?: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const s = useControlStyles();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      disabled={disabled}
      style={s.switchTarget}
      onPress={() => onValueChange(!value)}
      {...(Platform.OS === "web" && {
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key !== " " || disabled) return;
          event.preventDefault();
          if (!event.repeat) onValueChange(!value);
        },
      })}
    >
      <SwitchFace value={value} fullSize={fullSize} />
    </Pressable>
  );
}

const useControlStyles = createThemedStyles(({ colors }) => ({
  actionTarget: {
    minHeight: compactControl.targetSize,
    minWidth: compactControl.targetSize,
    maxWidth: "100%",
    flexShrink: 1,
    justifyContent: "center",
    ...(Platform.OS === "web" && { outlineColor: colors.accent, outlineOffset: -2 }),
  },
  actionFace: {
    ...compactControl.face,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  default: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.floatingBorder,
    paddingVertical: compactControl.face.paddingVertical - 1,
  },
  primary: { backgroundColor: colors.strong },
  accent: { backgroundColor: colors.accent },
  quiet: { backgroundColor: "transparent" },
  iconOnly: { width: compactControl.face.minHeight, paddingHorizontal: 0, alignSelf: "center" },
  actionLabel: { ...compactControl.label, fontWeight: "600", flexShrink: 1, textAlign: "center" },
  switchTarget: {
    minHeight: compactControl.targetSize,
    minWidth: compactControl.targetSize,
    flexShrink: 0,
    justifyContent: "center",
    alignItems: "flex-end",
  },
  switchTrack: {
    width: 52,
    height: compactControl.face.minHeight,
    borderRadius: compactControl.face.minHeight / 2,
    padding: 4,
  },
  switchThumb: { width: 24, height: 24, borderRadius: 12 },
  input: {
    minHeight: compactControl.targetSize,
    color: colors.text,
    // iOS Safari zooms focused controls with smaller text.
    fontSize: 16,
    lineHeight: 22,
    paddingVertical: 8,
  },
}));
