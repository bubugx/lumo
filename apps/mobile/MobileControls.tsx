import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  Pressable as NativePressable,
  Platform,
  AccessibilityInfo,
  StyleSheet,
  TextInput,
} from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import Ionicons from "./MobileIcon";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";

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
  compact = false,
}: {
  title: string;
  accessibilityLabel?: string;
  icon?: any;
  onPress: () => void;
  secondary?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  compact?: boolean;
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const foreground = destructive ? colors.danger : secondary ? colors.accent : colors.onStrong;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      hitSlop={compact ? 4 : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        compact && { minHeight: 36, paddingVertical: 6, paddingHorizontal: 12, borderRadius: 9 },
        (secondary || destructive) && styles.secondary,
        pressed && { opacity: 0.65 },
        disabled && { opacity: 0.4 },
      ]}
    >
      {icon && <Ionicons name={icon} size={16} color={foreground} />}
      <Text style={[styles.actionText, compact && { fontSize: 13 }, { color: foreground }]}>
        {title}
      </Text>
    </Pressable>
  );
}
