import { localize, mobileDeviceLabel } from "./mobile-copy";
import { useRef } from "react";
import { Text, View } from "react-native";
import Ionicons from "./MobileIcon";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";
import { Pressable } from "./MobileControls";
import { compactControl, mobileSettingsRow } from "./mobile-control-size";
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
  get connected() {
    return localize("已连接", "Connected");
  },
  get connecting() {
    return localize("连接中", "Connecting");
  },
  get waiting() {
    return localize("等待电脑上线或确认", "Waiting for the computer to come online or confirm");
  },
  get offline() {
    return localize("离线", "Offline");
  },
};
export function DeviceList({ devices, activeId, expandedId, disabled, onSelect, onMore }: Props) {
  const { colors: palette } = useMobileTheme();
  const styles = useStyles();
  const anchors = useRef(new Map<string, View>());
  return (
    <View style={styles.list}>
      {devices.map((device) => (
        <View key={device.id} style={[styles.row, device.id === activeId && styles.active]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize(
              "切换设备：{1}",
              "Switch device: {1}",
              mobileDeviceLabel(device),
            )}
            accessibilityState={{ selected: device.id === activeId }}
            disabled={disabled}
            onPress={() => onSelect(device)}
            style={styles.select}
          >
            <Ionicons name="desktop-outline" size={20} color={palette.secondary} />
            <View style={styles.copy}>
              <Text numberOfLines={1} style={styles.name}>
                {mobileDeviceLabel(device)}
              </Text>
              <Text numberOfLines={2} style={styles.status}>
                {statusText[device.status]}
              </Text>
            </View>
            {device.id === activeId && (
              <Ionicons name="checkmark" size={18} color={palette.secondary} />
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
              accessibilityLabel={localize(
                "更多操作：{1}",
                "More actions: {1}",
                mobileDeviceLabel(device),
              )}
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
const useStyles = createThemedStyles(({ colors: palette }) => ({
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
    minHeight: mobileSettingsRow.minHeight,
  },
  copy: { flex: 1, minWidth: 0 },
  name: { fontSize: 14, color: palette.text, lineHeight: 21 },
  status: { flexShrink: 1, fontSize: 12, color: palette.muted, lineHeight: 18 },
  more: {
    width: compactControl.targetSize,
    height: compactControl.targetSize,
    alignItems: "center",
    justifyContent: "center",
  },
}));
