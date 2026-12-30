import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type TextStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassMaterial, Pressable, ThemedTextInput, webFieldOutlineReset } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { NavigationModal } from "./NavigationModal";
import { localize } from "./mobile-copy";
import { useMobileStyles } from "./mobile-styles";
import { useMobileTheme } from "./mobile-theme";
import { mobileComposerSize } from "./mobile-control-size";
import { useMultilineInput } from "./use-multiline-input";

export function ComposerDock({ children, style, ...props }: React.ComponentProps<typeof View>) {
  const styles = useMobileStyles();
  return (
    <View {...props} style={[styles.composerDock, style]}>
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.floatingSurface,
          { borderWidth: 0, borderRadius: styles.composerDock.borderRadius },
        ]}
      >
        <GlassMaterial composer />
      </View>
      {children}
    </View>
  );
}

export function ComposerProject({
  name,
  onSelect,
  showFolder,
  viewportTop,
}: {
  name: string;
  onSelect?: () => void;
  showFolder: boolean;
  viewportTop: number;
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const inset = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const project = useRef<View>(null);
  const [lineHeight, setLineHeight] = useState(0);
  const [wrappedHeight, setWrappedHeight] = useState(0);
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number }>();
  const truncated = lineHeight > 0 && wrappedHeight > lineHeight + 1;
  const selectLabel = localize("选择项目：{1}", "Choose a project: {1}", name);
  const close = () => setAnchor(undefined);
  useEffect(() => {
    setAnchor(undefined);
  }, [width, fontScale]);

  const open = () => {
    const measure = (left: number, top: number, width: number, height: number) => {
      if (width > 0 && height > 0) setAnchor({ left, top, bottom: top + height });
    };
    if (Platform.OS === "web") project.current?.measureInWindow(measure);
    else project.current?.measure((_x, _y, w, h, left, top) => measure(left, top, w, h));
  };
  const onNamePress = truncated ? open : onSelect;
  const nameLabel = truncated
    ? localize("查看完整名称：{1}", "Show full name: {1}", name)
    : onSelect && selectLabel;
  const gap = 6;
  const viewportBottom = viewportTop + height;
  const maxWidth = Math.min(320, width - inset.left - inset.right - 24);
  const roomAbove = anchor ? anchor.top - viewportTop - inset.top - gap * 2 : 0;
  const roomBelow = anchor ? viewportBottom - inset.bottom - anchor.bottom - gap * 2 : 0;
  const above = roomAbove >= roomBelow;

  return (
    <View
      ref={project}
      collapsable={false}
      testID="mobile-composer-project"
      style={[styles.contextButton, styles.composerProject]}
    >
      {showFolder && (
        <Pressable
          accessibilityRole={onSelect ? "button" : undefined}
          accessibilityLabel={selectLabel}
          accessible={truncated && !!onSelect}
          aria-hidden={!truncated || !onSelect}
          tabIndex={truncated && onSelect ? 0 : -1}
          onPress={onSelect}
          style={styles.composerProjectTarget}
        >
          <Ionicons name="folder-outline" size={16} color={colors.secondary} />
        </Pressable>
      )}
      <Pressable
        accessibilityRole={onNamePress ? "button" : undefined}
        accessibilityLabel={nameLabel}
        tabIndex={onNamePress ? 0 : -1}
        onPress={onNamePress}
        style={[styles.composerProjectTarget, styles.composerProjectLabel]}
      >
        {/* Compare the wrapped name at the same width so the hint only appears for clipped text. */}
        <View pointerEvents="none" aria-hidden style={styles.composerProjectMeasure}>
          <Text
            style={styles.contextText}
            onLayout={({ nativeEvent }) => setWrappedHeight(nativeEvent.layout.height)}
          >
            {name}
          </Text>
        </View>
        <Text
          testID="mobile-composer-project-name"
          numberOfLines={1}
          ellipsizeMode="tail"
          onLayout={({ nativeEvent }) => setLineHeight(nativeEvent.layout.height)}
          style={styles.contextText}
        >
          {name}
        </Text>
      </Pressable>
      {truncated && anchor && (
        <NavigationModal
          visible
          transparent
          statusBarTranslucent
          navigationBarTranslucent
          onRequestClose={close}
        >
          <View style={{ height: viewportBottom }}>
            <Pressable
              testID="mobile-composer-project-tooltip-backdrop"
              accessible={false}
              aria-hidden
              tabIndex={-1}
              style={StyleSheet.absoluteFill}
              onPress={close}
            />
            <ScrollView
              role="tooltip"
              style={[
                styles.composerProjectTooltip,
                {
                  left: Math.max(
                    inset.left + 12,
                    Math.min(anchor.left, width - inset.right - 12 - maxWidth),
                  ),
                  maxWidth,
                  maxHeight: Math.max(0, above ? roomAbove : roomBelow),
                  ...(above
                    ? { bottom: viewportBottom - anchor.top + gap }
                    : { top: anchor.bottom + gap }),
                },
              ]}
              contentContainerStyle={styles.composerProjectTooltipContent}
            >
              <Text style={styles.composerProjectTooltipText}>{name}</Text>
            </ScrollView>
          </View>
        </NavigationModal>
      )}
    </View>
  );
}

const webInputStyle = {
  ...webFieldOutlineReset,
  WebkitAppearance: "none",
} as unknown as TextStyle;

export function ComposerInput({
  style,
  ref,
  value,
  onLayout,
  ...props
}: React.ComponentProps<typeof ThemedTextInput>) {
  const { nav } = useMobileTheme();
  const styles = useMobileStyles();
  const sizing = useMultilineInput(
    value,
    true,
    mobileComposerSize.minHeight,
    mobileComposerSize.maxHeight,
  );
  useImperativeHandle(ref, () => sizing.ref.current!, [sizing.ref]);
  return (
    <ThemedTextInput
      {...props}
      ref={sizing.ref}
      value={value}
      variant="unstyled"
      multiline
      onLayout={(event) => {
        sizing.onLayout?.(event);
        onLayout?.(event);
      }}
      onContentSizeChange={sizing.onContentSizeChange}
      scrollEnabled={sizing.scrollEnabled}
      placeholderTextColor={nav.secondary}
      style={[styles.composerInput, Platform.OS === "web" && webInputStyle, sizing.style, style]}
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
