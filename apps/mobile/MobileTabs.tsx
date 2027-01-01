import type { KeyboardEvent } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { Pressable } from "./MobileControls";
import { compactControl } from "./mobile-control-size";
import { createThemedStyles } from "./mobile-theme";

type Tab<T> = { value: T; label: string; accessibilityLabel?: string };

export function MobileTabs<T extends string>({
  id,
  label,
  tabs,
  value,
  onChange,
  variant = "line",
  panelId,
  trackTestID,
  scrollable = false,
}: {
  id: string;
  label: string;
  tabs: readonly Tab<T>[];
  value: T;
  onChange: (value: T) => void;
  variant?: "line" | "segmented";
  panelId?: string;
  trackTestID?: string;
  scrollable?: boolean;
}) {
  const s = useStyles();
  const segmented = variant === "segmented";

  function onKeyDown(event: KeyboardEvent, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
        next = (index + tabs.length - 1) % tabs.length;
        break;
      case "ArrowRight":
        next = (index + 1) % tabs.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextValue = tabs[next].value;
    const targetId = `${id}-${nextValue}`;
    const target = document.getElementById(targetId);
    target?.focus();
    onChange(nextValue);
    // Switching to or from team tasks can remount the tab bar.
    requestAnimationFrame(() => {
      if (target && !target.isConnected && document.activeElement === document.body)
        document.getElementById(targetId)?.focus();
    });
  }

  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={[s.row, segmented && s.segmented]}
    >
      {segmented && <View pointerEvents="none" testID={trackTestID} style={s.track} />}
      {tabs.map((tab, index) => {
        const selected = value === tab.value;
        return (
          <Pressable
            key={tab.value}
            nativeID={`${id}-${tab.value}`}
            accessibilityRole="tab"
            accessibilityLabel={tab.accessibilityLabel ?? tab.label}
            accessibilityState={{ selected }}
            aria-selected={selected}
            aria-controls={panelId}
            {...(Platform.OS === "web" && {
              tabIndex: selected ? (0 as const) : (-1 as const),
              onKeyDown: (event: KeyboardEvent) => onKeyDown(event, index),
            })}
            style={[
              s.tab,
              segmented ? s.segment : s.line,
              scrollable && s.scrollable,
              !segmented && selected && s.activeLine,
            ]}
            onPress={() => onChange(tab.value)}
          >
            <View style={[s.face, !segmented && s.lineFace, segmented && selected && s.activeFace]}>
              <Text style={[s.label, selected && s.activeLabel]}>{tab.label}</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  row: {
    flexDirection: "row",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  segmented: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    paddingHorizontal: 3,
    gap: 2,
    borderBottomWidth: 0,
  },
  track: {
    position: "absolute",
    top: compactControl.inset - 2,
    bottom: compactControl.inset - 2,
    left: 0,
    right: 0,
    borderRadius: 10,
    backgroundColor: colors.segmentedTrack,
  },
  tab: {
    minHeight: compactControl.targetSize,
    justifyContent: "center",
    ...(Platform.OS === "web" && { outlineColor: colors.accent, outlineOffset: -3 }),
  },
  line: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 4,
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  scrollable: { flexGrow: 0, flexBasis: "auto", flexShrink: 0, paddingHorizontal: 10 },
  activeLine: { borderBottomColor: colors.accent },
  segment: { flexShrink: 1 },
  face: compactControl.face,
  lineFace: { paddingHorizontal: 0 },
  activeFace: {
    backgroundColor: colors.surface,
    ...(Platform.OS === "android" && Number(Platform.Version) < 28
      ? { elevation: 1 }
      : { boxShadow: `0 1px 2px ${colors.shadow}14` }),
  },
  label: {
    ...compactControl.label,
    textAlign: "center",
    color: colors.secondary,
    fontWeight: "500",
  },
  activeLabel: { color: colors.text, fontWeight: "600" },
}));
