import { useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  AccessibilityInfo,
  Animated,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NavigationModal } from "./NavigationModal";
import { Pressable } from "./MobileControls";
import { webSelectControlProps, webSelectLabelProps } from "./MobileFormControls";
import Ionicons from "./MobileIcon";
import { localize } from "./mobile-copy";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";
import { compactControl, mobileFormControl, mobilePanelText } from "./mobile-control-size";

export const actionSheetRowInset = 16;

export function MobileActionSheetPanel({
  children,
  onClose,
  busy,
  style,
  handleTestID = "mobile-action-sheet-handle",
  ...props
}: Pick<
  React.ComponentProps<typeof View>,
  "testID" | "accessibilityLabel" | "accessibilityViewIsModal" | "role"
> & {
  children: ReactNode;
  onClose?: () => void;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
  handleTestID?: string;
}) {
  const styles = useStyles();
  const height = useRef(0);
  const closing = useRef(false);
  const direction = useRef<"pending" | "down" | "ignored">("ignored");
  const reduced = useRef(false);
  const translateY = useRef(new Animated.Value(0)).current;
  const options = useRef({ onClose, busy });
  options.current = { onClose, busy };

  useEffect(() => {
    if (Platform.OS === "web") {
      const query = window.matchMedia("(prefers-reduced-motion: reduce)");
      const update = () => {
        reduced.current = query.matches;
      };
      update();
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      reduced.current = value;
    });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      reduced.current = value;
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => () => translateY.stopAnimation(), [translateY]);

  const drag = useMemo(() => {
    const settle = (dismiss: boolean) => {
      closing.current = dismiss;
      Animated.timing(translateY, {
        toValue: dismiss ? height.current : 0,
        duration: reduced.current ? 0 : 160,
        useNativeDriver: Platform.OS !== "web",
      }).start(({ finished }) => {
        if (!finished || !dismiss) return;
        if (options.current.busy) settle(false);
        else options.current.onClose?.();
      });
    };
    const cancel = () => {
      if (direction.current === "down") settle(false);
      direction.current = "ignored";
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: (event) =>
        !options.current.busy && !closing.current && event.nativeEvent.touches.length === 1,
      onPanResponderGrant: () => {
        translateY.stopAnimation();
        translateY.setValue(0);
        direction.current = "pending";
      },
      onPanResponderStart: (_, { numberActiveTouches }) => {
        if (numberActiveTouches > 1) cancel();
      },
      onPanResponderMove: (_, { dx, dy, numberActiveTouches }) => {
        if (numberActiveTouches !== 1) {
          cancel();
          return;
        }
        if (direction.current === "pending" && Math.max(Math.abs(dx), Math.abs(dy)) >= 8)
          direction.current = dy > Math.abs(dx) ? "down" : "ignored";
        if (direction.current === "down")
          translateY.setValue(Math.min(height.current, Math.max(0, dy)));
      },
      onPanResponderRelease: (_, { dy }) => {
        if (direction.current === "down") settle(!options.current.busy && dy >= 72);
        direction.current = "ignored";
      },
      onPanResponderTerminate: cancel,
    });
  }, [translateY]);

  return (
    <Animated.View
      accessibilityViewIsModal
      {...props}
      onLayout={(event) => {
        height.current = event.nativeEvent.layout.height;
      }}
      style={[styles.sheet, style, { transform: [{ translateY }] }]}
    >
      <View testID={handleTestID} style={styles.handleArea} {...drag.panHandlers}>
        <View pointerEvents="none" style={styles.handle} />
      </View>
      {children}
    </Animated.View>
  );
}

export function MobileActionSheet({
  title,
  onClose,
  onShow,
  children,
  error,
  busy,
  selection,
  headerAction,
  footer,
  cancelLabel = localize("取消", "Cancel"),
  cancelAccessibilityLabel = cancelLabel,
}: {
  title: string;
  onClose: () => void;
  onShow?: () => void;
  children: ReactNode;
  error?: string;
  busy?: boolean;
  selection?: boolean;
  headerAction?: ReactNode;
  footer?: ReactNode;
  cancelLabel?: string;
  cancelAccessibilityLabel?: string;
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
      onShow={onShow}
      onRequestClose={close}
      keepBrowserEntryOnBack={busy}
    >
      <KeyboardAvoidingView
        style={[styles.overlay, { paddingTop: inset.top }]}
        behavior={footer && Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable
          testID="mobile-action-sheet-backdrop"
          accessible={false}
          aria-hidden
          tabIndex={-1}
          style={StyleSheet.absoluteFill}
          disabled={busy}
          onPress={close}
        />
        <MobileActionSheetPanel onClose={close} busy={busy} testID="mobile-action-sheet">
          <View
            style={[
              styles.titleArea,
              {
                paddingLeft: actionSheetRowInset + inset.left,
                paddingRight: actionSheetRowInset + inset.right,
              },
            ]}
          >
            <View style={styles.heading}>
              <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>
                {title}
              </Text>
              {headerAction}
            </View>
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
            contentContainerStyle={{ paddingLeft: inset.left, paddingRight: inset.right }}
          >
            {children}
          </ScrollView>
          <View
            style={[
              footer ? styles.footer : styles.cancelGroup,
              { paddingLeft: inset.left, paddingRight: inset.right, paddingBottom: inset.bottom },
            ]}
          >
            {footer ?? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={cancelAccessibilityLabel}
                disabled={busy}
                onPress={close}
                style={styles.row}
              >
                <Text style={styles.label}>{cancelLabel}</Text>
              </Pressable>
            )}
          </View>
        </MobileActionSheetPanel>
      </KeyboardAvoidingView>
    </NavigationModal>
  );
}

export function MobileActionSheetItem({
  label,
  onPress,
  disabled,
  danger,
  selected,
  accessibilityLabel = label,
  role = selected === undefined ? "button" : "radio",
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
  selected?: boolean;
  accessibilityLabel?: string;
  role?: "button" | "radio";
}) {
  const styles = useStyles();
  const { nav } = useMobileTheme();
  const selectable = selected !== undefined;
  return (
    <Pressable
      {...(selectable ? webSelectControlProps : {})}
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={role === "radio" ? { checked: selected } : { selected }}
      aria-checked={role === "radio" ? selected : undefined}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.row,
        styles.divided,
        selected && styles.selected,
        selectable && styles.selectable,
      ]}
    >
      <Text
        {...(selectable ? webSelectLabelProps : {})}
        style={[styles.label, danger && styles.destructive, selected && styles.selectedLabel]}
      >
        {label}
      </Text>
      {selected && (
        <View pointerEvents="none" aria-hidden style={styles.check}>
          <Ionicons name="checkmark" size={16} color={nav.accent} />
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
    alignSelf: "center",
    flexShrink: 1,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    overflow: "hidden",
    backgroundColor: colors.surface,
  },
  handleArea: {
    flexShrink: 0,
    height: 24,
    paddingTop: 8,
    alignItems: "center",
    ...(Platform.OS === "web" ? ({ touchAction: "none" } as ViewStyle) : {}),
  },
  handle: { width: 32, height: 4, borderRadius: 2, backgroundColor: colors.border },
  titleArea: { paddingBottom: 4 },
  heading: {
    minHeight: compactControl.targetSize,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  title: { ...mobilePanelText, flex: 1, fontWeight: "600", color: nav.text, textAlign: "center" },
  error: { fontSize: 13, lineHeight: 19, color: nav.destructive, paddingBottom: 6 },
  actions: { flexGrow: 0, flexShrink: 1 },
  row: {
    minHeight: compactControl.targetSize,
    justifyContent: "center",
    paddingHorizontal: actionSheetRowInset,
    paddingVertical: 8,
    backgroundColor: colors.surface,
  },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: nav.separator },
  label: { ...mobileFormControl, color: nav.text },
  selectable: { paddingRight: 40 },
  destructive: { color: nav.destructive },
  selected: { backgroundColor: nav.selected },
  selectedLabel: { color: nav.accent },
  check: {
    position: "absolute",
    right: actionSheetRowInset,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  cancelGroup: { borderTopWidth: 6, borderTopColor: nav.grouped },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: nav.separator },
}));
