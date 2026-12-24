import { useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import Ionicons from "./MobileIcon";
import { palette } from "@lumo/design-tokens";
import { Pressable } from "./MobileControls";
import type { SavedDevice } from "./connection-types";

type Props = {
  devices: SavedDevice[];
  activeId?: string;
  expandedId?: string;
  disabled: boolean;
  onSelect: (device: SavedDevice) => void;
  onMore: (device: SavedDevice, anchor: View) => void;
};
const statusText = {
  connected: "已连接",
  connecting: "连接中",
  waiting: "等待电脑上线或确认",
  offline: "离线",
};
export function DeviceList({ devices, activeId, expandedId, disabled, onSelect, onMore }: Props) {
  const anchors = useRef(new Map<string, View>());
  return (
    <View style={styles.list}>
      {devices.map((device) => (
        <View key={device.id} style={[styles.row, device.id === activeId && styles.active]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`切换设备：${device.name}`}
            accessibilityState={{ selected: device.id === activeId }}
            disabled={disabled}
            onPress={() => onSelect(device)}
            style={styles.select}
          >
            <Ionicons name="desktop-outline" size={20} color={palette.brand} />
            <View style={styles.copy}>
              <Text numberOfLines={1} style={styles.name}>
                {device.name}
              </Text>
              <Text numberOfLines={1} style={styles.status}>
                {statusText[device.status]}
              </Text>
            </View>
            {device.id === activeId && (
              <Ionicons name="checkmark" size={18} color={palette.brand} />
            )}
          </Pressable>
          <View
            collapsable={false}
            ref={(view) => {
              if (view) anchors.current.set(device.id, view);
              else anchors.current.delete(device.id);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`更多操作：${device.name}`}
              accessibilityState={{ expanded: device.id === expandedId }}
              style={styles.more}
              disabled={disabled}
              onPress={() => {
                const anchor = anchors.current.get(device.id);
                if (anchor) onMore(device, anchor);
              }}
            >
              <Ionicons name="ellipsis-horizontal" size={20} color={palette.muted} />
            </Pressable>
          </View>
        </View>
      ))}
    </View>
  );
}
const styles = StyleSheet.create({
  list: { gap: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 10 },
  active: { backgroundColor: palette.brandSoft },
  select: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    paddingLeft: 8,
    minHeight: 48,
  },
  copy: { flex: 1, minWidth: 0 },
  name: { fontSize: 14, color: palette.text, lineHeight: 21 },
  status: { flexShrink: 1, fontSize: 12, color: palette.muted, lineHeight: 18 },
  more: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
