import React, { useEffect, useState } from "react";
import {
  View,
  Text,
  Pressable as NativePressable,
  Platform,
  AccessibilityInfo,
  StyleSheet,
} from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import Ionicons from "./MobileIcon";
import { colors } from "./mobile-theme";
import { styles } from "./mobile-styles";

/** Keep compact controls tactile without changing their layout bounds. */
export function Pressable({
  style,
  ...props
}: React.ComponentProps<typeof NativePressable>) {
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
export function Glass({
  children,
  style,
  floating = false,
}: {
  children: React.ReactNode;
  style?: any;
  floating?: boolean;
}) {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (!floating || Platform.OS !== "ios") return;
    void AccessibilityInfo.isReduceTransparencyEnabled().then(setReduced);
    const subscription = AccessibilityInfo.addEventListener(
      "reduceTransparencyChanged",
      setReduced,
    );
    return () => subscription.remove();
  }, [floating]);
  if (!floating || reduced || Platform.OS === "android")
    return (
      <View
        style={[
          styles.glass,
          style,
          reduced && { backgroundColor: colors.surface },
        ]}
      >
        {children}
      </View>
    );
  return (
    <BlurView
      intensity={55}
      tint="light"
      style={[styles.glass, styles.liquid, style]}
    >
      <LinearGradient
        pointerEvents="none"
        colors={["#ffffffc0", "#ffffff18", "#ffffff70"]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {children}
    </BlurView>
  );
}
export function Action({
  title,
  icon,
  onPress,
  secondary = false,
  disabled = false,
  compact = false,
}: {
  title: string;
  icon?: any;
  onPress: () => void;
  secondary?: boolean;
  disabled?: boolean;
  compact?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      disabled={disabled}
      hitSlop={compact ? 4 : undefined}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        compact && { minHeight: 36, paddingVertical: 6, paddingHorizontal: 12, borderRadius: 9 },
        secondary && styles.secondary,
        pressed && { opacity: 0.65 },
        disabled && { opacity: 0.4 },
      ]}
    >
      {icon && (
        <Ionicons
          name={icon}
          size={16}
          color={secondary ? colors.accent : "#fff"}
        />
      )}
      <Text style={[styles.actionText, compact && { fontSize: 13 }, secondary && { color: colors.accent }]}>
        {title}
      </Text>
    </Pressable>
  );
}
