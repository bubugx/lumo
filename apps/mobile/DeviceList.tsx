import { Pressable, StyleSheet, Text, View } from "react-native";
import Ionicons from "./MobileIcon";
import { palette } from "@lumo/design-tokens";
import type { SavedDevice } from "./connection-types";

type Props = {
  devices: SavedDevice[];
  activeId?: string;
  disabled: boolean;
  onSelect: (device: SavedDevice) => void;
  onManage: (device: SavedDevice) => void;
  compact?: boolean;
};
const statusText = {
  connected: "已连接",
  connecting: "连接中",
  waiting: "等待电脑上线或确认",
  offline: "离线",
};
export function DeviceList({
  devices,
  activeId,
  disabled,
  onSelect,
  onManage,
  compact = false,
}: Props) {
  return (
    <View style={[styles.list, compact && { marginTop: 0, gap: 2 }]}>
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
            <View
              style={[
                styles.copy,
                compact && { flexDirection: "row", alignItems: "center", gap: 8 },
              ]}
            >
              <Text numberOfLines={1} style={[styles.name, compact && { fontSize: 14, flex: 1 }]}>
                {device.name}
              </Text>
              <Text numberOfLines={1} style={styles.status}>
                {!compact && device.id === activeId ? "当前设备 · " : ""}
                {statusText[device.status]}
              </Text>
            </View>
            {device.id === activeId && (
              <Ionicons name="checkmark" size={18} color={palette.brand} />
            )}
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`管理设备：${device.name}`}
            style={styles.manage}
            disabled={disabled}
            onPress={() => onManage(device)}
          >
            <Ionicons name="ellipsis-horizontal" size={20} color={palette.muted} />
          </Pressable>
        </View>
      ))}
    </View>
  );
}
const styles = StyleSheet.create({
  list: { gap: 8, marginTop: 16 },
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
  name: { fontSize: 15, color: palette.text, lineHeight: 22 },
  status: { flexShrink: 1, fontSize: 12, color: palette.muted, lineHeight: 18 },
  manage: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
