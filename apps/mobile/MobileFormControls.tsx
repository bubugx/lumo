import { useState } from "react";
import type { ComponentProps, ReactNode, RefObject } from "react";
import {
  Platform,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type TextInput,
  type ViewStyle,
} from "react-native";
import { Pressable, ThemedTextInput, webFieldOutlineReset } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { localize } from "./mobile-copy";
import { compactControl, mobileFormControl } from "./mobile-control-size";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";
import { useMultilineInput } from "./use-multiline-input";

const formControlHeight = compactControl.face.minHeight;
const maximumTextAreaHeight = 144;
const webFieldStyle: TextStyle | undefined =
  Platform.OS === "web" ? webFieldOutlineReset : undefined;

export const webSelectControlProps =
  Platform.OS === "web" ? { dataSet: { selectControl: "true" } } : {};
export const webSelectLabelProps =
  Platform.OS === "web" ? { dataSet: { selectLabel: "true" } } : {};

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
  inputRef,
  style,
  onFocus,
  onBlur,
  ...inputProps
}: Omit<InputProps, "variant" | "onContentSizeChange" | "onLayout" | "ref"> & {
  maxContentHeight?: number;
  inputRef?: RefObject<TextInput | null>;
}) {
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  const minHeight = Number(StyleSheet.flatten(style)?.minHeight) || formControlHeight;
  const sizing = useMultilineInput(
    value,
    !!multiline,
    minHeight,
    Math.max(minHeight, maxContentHeight),
    inputRef,
  );

  return (
    <ThemedTextInput
      {...inputProps}
      ref={sizing.ref}
      value={value}
      multiline={multiline}
      editable={editable}
      onLayout={sizing.onLayout}
      onContentSizeChange={sizing.onContentSizeChange}
      scrollEnabled={sizing.scrollEnabled}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        onBlur?.(event);
      }}
      style={[
        styles.control,
        styles.input,
        webFieldStyle,
        multiline && styles.multiline,
        multiline && sizing.style,
        editable === false && styles.disabled,
        style,
        focused && editable !== false && styles.focused,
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
  icon,
  language,
  expanded,
  ...props
}: Omit<ComponentProps<typeof Pressable>, "children" | "style"> & {
  value: string;
  icon?: ComponentProps<typeof Ionicons>["name"];
  language?: string;
  expanded?: boolean;
}) {
  const styles = useStyles();
  const { colors } = useMobileTheme();
  return (
    <Pressable
      {...webSelectControlProps}
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      hitSlop={{ top: compactControl.inset, bottom: compactControl.inset }}
      {...props}
      style={[styles.control, styles.select]}
    >
      {icon && <Ionicons name={icon} size={14} color={colors.secondary} />}
      <Text
        {...webSelectLabelProps}
        numberOfLines={1}
        accessibilityLanguage={language}
        style={styles.value}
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
  onFocus,
  onBlur,
  ...props
}: Omit<InputProps, "style"> & {
  onClear?: () => void;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles();
  const { colors } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.control, styles.select, containerStyle, focused && styles.searchFocused]}>
      <Ionicons name="search-outline" size={14} color={colors.muted} />
      <ThemedTextInput
        returnKeyType="search"
        {...props}
        underlineColorAndroid="transparent"
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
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

const useStyles = createThemedStyles(({ colors }) => ({
  row: { flexDirection: "row", alignItems: "flex-end", gap: 12 },
  field: { width: "100%", flexShrink: 1, minWidth: 0, gap: 5 },
  label: { fontSize: 12, lineHeight: 17, fontWeight: "500", color: colors.text },
  optional: { fontWeight: "400", color: colors.secondary },
  control: {
    minHeight: formControlHeight,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.fieldBorder,
    backgroundColor: colors.surface,
    borderRadius: compactControl.face.borderRadius,
    paddingHorizontal: compactControl.face.paddingHorizontal,
  },
  focused: { borderColor: colors.inputBorder },
  input: {
    ...mobileFormControl,
    minHeight: formControlHeight,
    color: colors.text,
    paddingVertical: 5,
    textAlignVertical: "center",
  },
  multiline: { textAlignVertical: "top" },
  select: { flexDirection: "row", alignItems: "center", gap: 6 },
  value: { ...mobileFormControl, flex: 1, minWidth: 0, color: colors.text },
  searchFocused: { backgroundColor: colors.hover },
  searchInput: { ...mobileFormControl, minWidth: 0, flex: 1, padding: 0, color: colors.text },
  clear: { width: 26, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  disabled: { opacity: 0.55 },
}));
