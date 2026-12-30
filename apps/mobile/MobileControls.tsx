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
} from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import Ionicons from "./MobileIcon";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import { compactControl } from "./mobile-control-size";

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
export function Glass({ children, style }: { children: React.ReactNode; style?: any }) {
  const styles = useMobileStyles();
  return <View style={[styles.glass, style]}>{children}</View>;
}

export function ThemedTextInput(props: React.ComponentPropsWithRef<typeof TextInput>) {
  const { colors, scheme } = useMobileTheme();
  return <TextInput keyboardAppearance={scheme} placeholderTextColor={colors.muted} {...props} />;
}

export function GlassMaterial() {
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
        appearance === "contrast" && styles.highContrastGlass,
      ]}
    >
      {translucent && (
        <>
          {Platform.OS === "ios" && (
            <BlurView intensity={56} tint={scheme} style={StyleSheet.absoluteFill} />
          )}
          <LinearGradient
            colors={colors.glassGradient}
            locations={[0, 0.47, 1]}
            start={{ x: 0.15, y: 0 }}
            end={{ x: 0.85, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
        </>
      )}
    </View>
  );
}
export function Action({
  title,
  accessibilityLabel = title,
  icon,
  onPress,
  secondary = false,
  destructive = false,
  disabled = false,
  accent = false,
  pending = false,
  plain = false,
  iconOnly = false,
}: {
  title: string;
  accessibilityLabel?: string;
  icon?: any;
  onPress: () => void;
  secondary?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  accent?: boolean;
  pending?: boolean;
  plain?: boolean;
  iconOnly?: boolean;
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const foreground = destructive
    ? colors.danger
    : plain
      ? colors.secondary
      : secondary
        ? colors.accent
        : accent
          ? colors.onAccent
          : colors.onStrong;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ busy: pending, disabled: disabled || pending }}
      disabled={disabled || pending}
      hitSlop={{
        top: compactControl.inset,
        bottom: compactControl.inset,
        left: iconOnly ? compactControl.inset : 0,
        right: iconOnly ? compactControl.inset : 0,
      }}
      onPress={onPress}
      style={[
        styles.action,
        (secondary || (destructive && !plain)) && styles.secondary,
        accent && { backgroundColor: colors.accent },
        plain && { backgroundColor: "transparent", alignSelf: "flex-start" },
        iconOnly && { width: compactControl.face.minHeight, padding: 0 },
      ]}
    >
      {pending ? (
        <ActivityIndicator size={14} color={foreground} />
      ) : (
        icon && <Ionicons name={icon} size={iconOnly ? 18 : 14} color={foreground} />
      )}
      {!iconOnly && <Text style={[styles.actionText, { color: foreground }]}>{title}</Text>}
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

export function SwitchFace({ value }: { value: boolean }) {
  const styles = useMobileStyles();
  return (
    <View pointerEvents="none" style={[styles.switchTrack, value && styles.switchEnabled]}>
      <View style={[styles.switchThumb, value && styles.switchThumbEnabled]} />
    </View>
  );
}

export function ControlSwitch({
  accessibilityLabel,
  value,
  disabled,
  onValueChange,
}: {
  accessibilityLabel: string;
  value: boolean;
  disabled?: boolean;
  onValueChange: (next: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      disabled={disabled}
      hitSlop={{ top: compactControl.inset, bottom: compactControl.inset }}
      onPress={() => onValueChange(!value)}
      {...(Platform.OS === "web" && {
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key !== " " || disabled) return;
          event.preventDefault();
          if (!event.repeat) onValueChange(!value);
        },
      })}
    >
      <SwitchFace value={value} />
    </Pressable>
  );
}
