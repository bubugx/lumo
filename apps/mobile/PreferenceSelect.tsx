import { NavigationModal } from "./NavigationModal";
import { useEffect, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Glass, Pressable } from "./MobileControls";
import { SelectTrigger, webSelectControlProps, webSelectLabelProps } from "./MobileFormControls";
import Ionicons from "./MobileIcon";
import { useMobileStyles } from "./mobile-styles";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";

const web = Platform.OS === "web";
const rowHeight = 48;
const menuPadding = 6;
const gap = 6;

export function PreferenceSelect<T extends string>({
  id,
  icon,
  label,
  preference,
  options,
  onChange,
  compact = false,
  disabled = false,
}: {
  id: string;
  icon: React.ComponentProps<typeof Ionicons>["name"];
  label: string;
  preference: T;
  options: readonly { value: T; label: string; language?: string }[];
  onChange: (value: T) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useMobileTheme();
  const dropdown = useStyles();
  const styles = useMobileStyles();
  const triggerId = `${id}-trigger`;
  const popupId = `${id}-popup`;
  const menuId = `${id}-menu`;
  const selected = options.find(({ value }) => value === preference) ?? options[0];
  const row = useRef<View>(null);
  const [anchor, setAnchor] = useState<{
    right: number;
    width: number;
    top: number;
    height: number;
  }>();
  const { width, height, fontScale } = useWindowDimensions();
  const inset = useSafeAreaInsets();

  useEffect(() => setAnchor(undefined), [width, height, fontScale]);

  const open = () => {
    const position = (left: number, top: number, width: number, height: number) => {
      if (width > 0 && height > 0) setAnchor({ right: left + width, width, top, height });
    };
    if (web) {
      document.getElementById(triggerId)?.focus({ preventScroll: true });
      row.current?.measureInWindow(position);
    } else {
      // The native modal covers the screen, including space behind the status bar.
      row.current?.measure((_x, _y, width, height, left, top) =>
        position(left, top, width, height),
      );
    }
  };
  const close = () => setAnchor(undefined);
  const availableBelow = anchor ? height - inset.bottom - anchor.top - anchor.height - gap * 2 : 0;
  const availableAbove = anchor ? anchor.top - inset.top - gap * 2 : 0;
  const estimatedHeight =
    options.length * Math.max(rowHeight, fontScale * 20 + 16) + menuPadding * 2;
  const above = availableBelow < estimatedHeight && availableAbove > availableBelow;

  const trigger = {
    nativeID: triggerId,
    testID: triggerId,
    accessibilityLabel: `${label}, ${selected.label}`,
    accessibilityState: { expanded: !!anchor },
    "aria-expanded": !!anchor,
    ...(web && {
      "aria-haspopup": "dialog" as const,
      "aria-controls": anchor ? popupId : undefined,
    }),
    onPress: open,
    disabled,
  };
  return (
    <>
      <View ref={row} collapsable={false}>
        {compact ? (
          <SelectTrigger
            {...trigger}
            value={selected.label}
            icon={icon}
            language={selected.language}
            expanded={!!anchor}
          />
        ) : (
          <Glass style={styles.settingsCard}>
            <Pressable
              {...webSelectControlProps}
              {...trigger}
              accessibilityRole="button"
              style={styles.settingsRow}
            >
              <Ionicons name={icon} size={18} color={colors.secondary} />
              <Text numberOfLines={1} style={styles.settingsLabel}>
                {label}
              </Text>
              <Text
                {...webSelectLabelProps}
                numberOfLines={1}
                accessibilityLanguage={selected.language}
                style={styles.settingsValue}
              >
                {selected.label}
              </Text>
              <Ionicons
                name={anchor ? "chevron-up" : "chevron-down"}
                size={16}
                color={colors.muted}
              />
            </Pressable>
          </Glass>
        )}
      </View>
      {anchor && (
        <NavigationModal
          visible
          transparent
          statusBarTranslucent
          navigationBarTranslucent
          {...(web ? { nativeID: popupId, accessibilityLabel: label } : {})}
          onRequestClose={close}
          onShow={
            web
              ? () =>
                  requestAnimationFrame(() =>
                    document.getElementById(`${id}-${preference}`)?.focus({ preventScroll: true }),
                  )
              : undefined
          }
        >
          <View style={StyleSheet.absoluteFill}>
            <Pressable
              testID={`${id}-backdrop`}
              accessible={false}
              aria-hidden
              tabIndex={-1}
              style={StyleSheet.absoluteFill}
              onPress={close}
            />
            <View
              nativeID={menuId}
              testID={menuId}
              accessibilityViewIsModal
              accessibilityRole="radiogroup"
              accessibilityLabel={label}
              style={[
                dropdown.menu,
                {
                  right: Math.max(inset.right + 12, width - anchor.right),
                  width: Math.min(216, anchor.width),
                  maxHeight: Math.max(
                    rowHeight + menuPadding * 2,
                    above ? availableAbove : availableBelow,
                  ),
                  ...(above
                    ? { bottom: height - anchor.top + gap }
                    : { top: anchor.top + anchor.height + gap }),
                },
              ]}
            >
              <ScrollView
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={dropdown.options}
              >
                {options.map(({ value, label, language }, index) => {
                  const checked = preference === value;
                  const optionId = `${id}-${value}`;
                  const choose = () => {
                    close();
                    onChange(value);
                  };
                  return (
                    <Pressable
                      {...webSelectControlProps}
                      key={value}
                      nativeID={optionId}
                      testID={optionId}
                      accessibilityRole="radio"
                      accessibilityLabel={label}
                      accessibilityState={{ checked }}
                      aria-checked={checked}
                      accessibilityLanguage={language}
                      {...(web
                        ? {
                            tabIndex: checked ? (0 as const) : (-1 as const),
                            onKeyDown: (event: React.KeyboardEvent) => {
                              if (event.key === " ") {
                                event.preventDefault();
                                if (!event.repeat) choose();
                                return;
                              }
                              const next = {
                                ArrowUp: (index + options.length - 1) % options.length,
                                ArrowDown: (index + 1) % options.length,
                                Home: 0,
                                End: options.length - 1,
                              }[event.key as "ArrowUp" | "ArrowDown" | "Home" | "End"];
                              if (typeof next !== "number") return;
                              event.preventDefault();
                              document.getElementById(`${id}-${options[next].value}`)?.focus();
                            },
                          }
                        : {})}
                      style={[dropdown.option, checked && dropdown.checked]}
                      onPress={choose}
                    >
                      <Text {...webSelectLabelProps} style={styles.settingsLabel}>
                        {label}
                      </Text>
                      {checked && <Ionicons name="checkmark" size={18} color={colors.accent} />}
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          </View>
        </NavigationModal>
      )}
    </>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  menu: {
    position: "absolute",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    boxShadow: `0 6px 24px ${colors.shadow}14`,
  },
  options: { padding: menuPadding },
  option: {
    minHeight: rowHeight,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  checked: { backgroundColor: colors.selection },
}));
