import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NavigationModal } from "./NavigationModal";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { localize } from "./mobile-copy";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";

export function MobileActionSheet({
  title,
  onClose,
  children,
  error,
  busy,
  selection,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  error?: string;
  busy?: boolean;
  selection?: boolean;
}) {
  const styles = useStyles();
  const inset = useSafeAreaInsets();
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <NavigationModal
      visible
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType="none"
      accessibilityLabel={title}
      onRequestClose={close}
    >
      <View style={[styles.overlay, { paddingTop: inset.top }]}>
        <Pressable
          testID="mobile-action-sheet-backdrop"
          accessible={false}
          aria-hidden
          tabIndex={-1}
          style={StyleSheet.absoluteFill}
          disabled={busy}
          onPress={close}
        />
        <View accessibilityViewIsModal testID="mobile-action-sheet" style={styles.sheet}>
          <View
            style={[
              styles.titleArea,
              { paddingLeft: 24 + inset.left, paddingRight: 24 + inset.right },
            ]}
          >
            <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>
              {title}
            </Text>
            {!!error && (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            )}
          </View>
          <ScrollView
            accessibilityRole={selection ? "radiogroup" : undefined}
            accessibilityLabel={selection ? title : undefined}
            keyboardShouldPersistTaps="handled"
            style={styles.actions}
          >
            {children}
          </ScrollView>
          <View style={[styles.cancelGroup, { paddingBottom: inset.bottom }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("取消", "Cancel")}
              disabled={busy}
              onPress={close}
              style={styles.row}
            >
              <Text style={styles.label}>{localize("取消", "Cancel")}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </NavigationModal>
  );
}

export function MobileActionSheetItem({
  label,
  onPress,
  disabled,
  danger,
  selected,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
  selected?: boolean;
}) {
  const styles = useStyles();
  const { nav } = useMobileTheme();
  const inset = useSafeAreaInsets();
  const selection = selected !== undefined;
  const sidePadding = (selection ? 44 : 20) + Math.max(inset.left, inset.right);
  return (
    <Pressable
      accessibilityRole={selection ? "radio" : "button"}
      accessibilityLabel={label}
      accessibilityState={selection ? { checked: selected } : undefined}
      aria-checked={selected}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.row,
        styles.divided,
        selected && styles.selected,
        { paddingHorizontal: sidePadding },
      ]}
    >
      <Text style={[styles.label, danger && styles.destructive, selected && styles.selectedLabel]}>
        {label}
      </Text>
      {selected && (
        <View pointerEvents="none" aria-hidden style={[styles.check, { right: 20 + inset.right }]}>
          <Ionicons name="checkmark" size={18} color={nav.accent} />
        </View>
      )}
    </Pressable>
  );
}

const useStyles = createThemedStyles(({ colors, nav }) => ({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    alignItems: "center",
    backgroundColor: colors.softScrim,
  },
  sheet: {
    width: "100%",
    maxWidth: 720,
    maxHeight: "75%",
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: "hidden",
    backgroundColor: colors.surface,
  },
  titleArea: { paddingVertical: 17, gap: 8 },
  title: { fontSize: 14, lineHeight: 20, color: nav.secondary, textAlign: "center" },
  error: { fontSize: 13, lineHeight: 19, color: nav.destructive, textAlign: "center" },
  actions: { flexGrow: 0, flexShrink: 1 },
  row: {
    minHeight: 56,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 14,
    backgroundColor: colors.surface,
  },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: nav.separator },
  label: { fontSize: 17, lineHeight: 23, color: nav.text, textAlign: "center" },
  destructive: { color: nav.destructive },
  selected: { backgroundColor: nav.selected },
  selectedLabel: { color: nav.accent },
  check: { position: "absolute", top: 0, bottom: 0, justifyContent: "center" },
  cancelGroup: { borderTopWidth: 8, borderTopColor: nav.grouped },
}));
