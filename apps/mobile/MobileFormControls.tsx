import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Pressable, ThemedTextInput } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { localize } from "./mobile-copy";
import { compactControl } from "./mobile-control-size";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";

const formControlHeight = compactControl.face.minHeight;
const maximumTextAreaHeight = 144;
const webFieldStyle: TextStyle | undefined =
  Platform.OS === "web" ? { outlineWidth: 0, boxShadow: "none" } : undefined;

// iOS WebKit zooms when an input below 16px receives focus. Match the select
// value to the input on those devices and leave pinch-to-zoom available.
const iosWeb =
  Platform.OS === "web" &&
  typeof navigator !== "undefined" &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
const fieldText = {
  ...compactControl.label,
  fontSize: iosWeb ? 16 : compactControl.label.fontSize,
  lineHeight: 20,
};

export function FormRow({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.row}>{children}</View>;
}

export function FormField({
  label,
  optional,
  children,
}: {
  label: string;
  optional?: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.field}>
      <Text style={styles.label}>
        {label}
        {optional && <Text style={styles.optional}> {localize("· 可选", "· Optional")}</Text>}
      </Text>
      {children}
    </View>
  );
}

type InputProps = ComponentProps<typeof ThemedTextInput>;

export function FieldInput({
  value,
  multiline,
  editable,
  maxContentHeight = maximumTextAreaHeight,
  style,
  ...inputProps
}: Omit<InputProps, "onFocus" | "onBlur" | "onContentSizeChange" | "onLayout" | "ref"> & {
  maxContentHeight?: number;
}) {
  const styles = useStyles();
  const input = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(formControlHeight);
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || !multiline) return;
    const textarea = input.current as unknown as HTMLTextAreaElement | null;
    if (!textarea) return;
    const previousHeight = textarea.style.height;
    textarea.style.height = "0px";
    const nextHeight = textarea.scrollHeight + textarea.offsetHeight - textarea.clientHeight;
    textarea.style.height = previousHeight;
    setHeight(nextHeight);
  }, [value, width, multiline]);

  return (
    <ThemedTextInput
      {...inputProps}
      ref={input}
      value={value}
      multiline={multiline}
      editable={editable}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onLayout={
        multiline && Platform.OS === "web"
          ? ({ nativeEvent }) => setWidth(nativeEvent.layout.width)
          : undefined
      }
      onContentSizeChange={
        multiline && Platform.OS !== "web"
          ? ({ nativeEvent }) => setHeight(nativeEvent.contentSize.height)
          : undefined
      }
      underlineColorAndroid="transparent"
      style={[
        styles.control,
        styles.input,
        webFieldStyle,
        multiline && styles.multiline,
        {
          height:
            multiline && value
              ? Math.max(formControlHeight, Math.min(maxContentHeight, height))
              : formControlHeight,
        },
        focused && editable !== false && styles.focused,
        editable === false && styles.disabled,
        style,
      ]}
    />
  );
}

export function FormInput({
  label,
  optional,
  disabled,
  ...inputProps
}: Omit<ComponentProps<typeof FieldInput>, "editable" | "accessibilityLabel"> & {
  label: string;
  optional?: boolean;
  disabled?: boolean;
}) {
  return (
    <FormField label={label} optional={optional}>
      <FieldInput {...inputProps} accessibilityLabel={label} editable={!disabled} />
    </FormField>
  );
}

export function SelectTrigger({
  value,
  fieldName,
  icon,
  expanded,
  language,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children" | "style"> & {
  value: string;
  fieldName?: string;
  icon?: ComponentProps<typeof Ionicons>["name"];
  expanded?: boolean;
  language?: string;
}) {
  const styles = useStyles();
  const { colors } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      hitSlop={{ top: compactControl.inset, bottom: compactControl.inset }}
      {...props}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={[
        styles.control,
        styles.select,
        webFieldStyle,
        focused && !props.disabled && styles.focused,
      ]}
    >
      {icon && <Ionicons name={icon} size={14} color={colors.secondary} />}
      {fieldName && (
        <Text numberOfLines={1} style={styles.fieldName}>
          {fieldName}
        </Text>
      )}
      <Text
        accessibilityLanguage={language}
        numberOfLines={1}
        style={[styles.value, !!fieldName && styles.inlineValue]}
      >
        {value}
      </Text>
      <Ionicons
        name={expanded ? "chevron-up" : "chevron-down"}
        size={13}
        color={colors.secondary}
      />
    </Pressable>
  );
}

export function FormSelect({
  label,
  accessibilityLabel = label,
  value,
  disabled,
  onPress,
}: {
  label: string;
  accessibilityLabel?: string;
  value: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <FormField label={label}>
      <SelectTrigger
        value={value}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={value}
        aria-haspopup="dialog"
        disabled={disabled}
        onPress={onPress}
      />
    </FormField>
  );
}

export function SearchInput({
  onClear,
  containerStyle,
  ...props
}: Omit<InputProps, "style" | "onFocus" | "onBlur"> & {
  onClear?: () => void;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles();
  const { colors } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.control, styles.select, focused && styles.focused, containerStyle]}>
      <Ionicons name="search-outline" size={14} color={colors.muted} />
      <ThemedTextInput
        returnKeyType="search"
        {...props}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        underlineColorAndroid="transparent"
        style={[styles.searchInput, webFieldStyle]}
      />
      {onClear && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={localize("清空搜索", "Clear search")}
          onPress={onClear}
          hitSlop={6}
          style={styles.clear}
        >
          <Ionicons name="close-circle" size={16} color={colors.muted} />
        </Pressable>
      )}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors, nav }) => ({
  row: { flexDirection: "row", alignItems: "flex-end", gap: 12 },
  field: { width: "100%", flexShrink: 1, minWidth: 0, gap: 5 },
  label: { fontSize: 12, lineHeight: 17, fontWeight: "500", color: colors.text },
  optional: { fontWeight: "400", color: colors.secondary },
  control: {
    minHeight: formControlHeight,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: nav.separator,
    backgroundColor: nav.grouped,
    borderRadius: compactControl.face.borderRadius,
    paddingHorizontal: compactControl.face.paddingHorizontal,
  },
  input: {
    ...fieldText,
    minHeight: formControlHeight,
    color: colors.text,
    paddingVertical: 5,
    textAlignVertical: "center",
  },
  multiline: { textAlignVertical: "top" },
  select: { flexDirection: "row", alignItems: "center", gap: 6 },
  fieldName: { ...compactControl.label, flex: 1, minWidth: 0, color: colors.text },
  value: { ...fieldText, flex: 1, minWidth: 0, color: colors.text },
  inlineValue: { flexGrow: 0, flexShrink: 1, maxWidth: "55%", color: colors.secondary },
  searchInput: { ...fieldText, minWidth: 0, flex: 1, padding: 0, color: colors.text },
  clear: { width: 26, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  focused: { borderColor: colors.inputBorder },
  disabled: { opacity: 0.55 },
}));
