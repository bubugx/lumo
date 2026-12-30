import React from "react";
import { ActivityIndicator, Platform, StyleSheet, Text, View, type TextStyle } from "react-native";
import { GlassMaterial, Pressable, ThemedTextInput } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { localize } from "./mobile-copy";
import { useMobileStyles } from "./mobile-styles";
import { useMobileTheme } from "./mobile-theme";

export function ComposerDock({ children, style, ...props }: React.ComponentProps<typeof View>) {
  const styles = useMobileStyles();
  return (
    <View {...props} style={[styles.composerDock, style]}>
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.floatingSurface,
          { borderRadius: styles.composerDock.borderRadius },
        ]}
      >
        <GlassMaterial />
      </View>
      {children}
    </View>
  );
}

const webInputStyle = {
  outlineStyle: "none",
  outlineWidth: 0,
  boxShadow: "none",
  WebkitAppearance: "none",
} as unknown as TextStyle;

export function ComposerInput({ style, ...props }: React.ComponentProps<typeof ThemedTextInput>) {
  const { nav } = useMobileTheme();
  const styles = useMobileStyles();
  return (
    <ThemedTextInput
      {...props}
      multiline
      underlineColorAndroid="transparent"
      placeholderTextColor={nav.secondary}
      style={[styles.composerInput, Platform.OS === "web" && webInputStyle, style]}
    />
  );
}

export function ComposerSend({
  label,
  pending,
  ...props
}: Pick<React.ComponentProps<typeof Pressable>, "disabled" | "onPress" | "onPointerDown"> & {
  label: string;
  pending?: boolean;
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  return (
    <Pressable
      {...props}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.iconButton}
    >
      <View style={styles.send}>
        {pending ? (
          <ActivityIndicator
            size="small"
            color={colors.onStrong}
            accessibilityLabel={localize(
              "等待电脑接收消息",
              "Waiting for the computer to receive the message",
            )}
          />
        ) : (
          <Ionicons name="arrow-up" size={17} color={colors.onStrong} />
        )}
      </View>
    </Pressable>
  );
}

export function ComposerAttachment({
  name,
  disabled,
  onRemove,
}: {
  name: string;
  disabled?: boolean;
  onRemove: () => void;
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={localize("移除附件：{1}", "Remove attachment: {1}", name)}
      disabled={disabled}
      onPress={onRemove}
      style={styles.attachmentChip}
    >
      <Ionicons name="document-outline" size={16} color={colors.accent} />
      <Text numberOfLines={1} style={{ maxWidth: 180, color: colors.text }}>
        {name}
      </Text>
      <Ionicons name="close" size={14} color={colors.muted} />
    </Pressable>
  );
}
