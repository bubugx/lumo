import { useCallback, useState, type ComponentProps } from "react";
import {
  Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions,
  type GestureResponderEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRemoteWindow } from "@lumo/ui/remote-window";
import { connection } from "./connection";
import Icon from "./MobileIcon";

const tone = {
  stage: "#19191d",
  ring: "#28282e",
  center: "#202026",
  border: "#51505a",
  line: "#414048",
  text: "#f3f1f6",
  muted: "#c5c2cd",
  allow: "#dacdff",
  disconnect: "#ffb4b8",
  connected: "#9ad9b8",
};
const wheelSize = 240;
const center = wheelSize / 2;
const directions = [0, 72, 144, 216, 288];

function wheelPoint(angle: number, radius: number) {
  const radians = angle * Math.PI / 180;
  return {
    x: center + Math.sin(radians) * radius,
    y: center - Math.cos(radians) * radius,
  };
}

function pressPoint(event: GestureResponderEvent) {
  if (Platform.OS !== "web") return { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY };
  const target = event.currentTarget as unknown as HTMLElement;
  const pointer = event.nativeEvent as unknown as MouseEvent;
  const rect = target.getBoundingClientRect();
  return { x: pointer.clientX - rect.left, y: pointer.clientY - rect.top, width: rect.width, height: rect.height };
}

type WheelAction = {
  label: string;
  name: string;
  icon: ComponentProps<typeof Icon>["name"];
  color?: string;
  disabled?: boolean;
  press: () => void;
};

function RemoteControls({
  expanded, onToggle, actions,
}: {
  expanded: boolean;
  onToggle: () => void;
  actions: WheelAction[];
}) {
  return (
    <View pointerEvents="box-none" style={styles.wheel}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={expanded ? "收起远程操作" : "展开远程操作"}
        accessibilityState={{ expanded }}
        hitSlop={4}
        onPress={onToggle}
        style={({ pressed }) => [styles.toggle, expanded && styles.toggleOpen, pressed && styles.pressed]}
      >
        <Icon accessible={false} name={expanded ? "close-outline" : "options-outline"} size={22} color={tone.text} />
      </Pressable>
      {expanded && (
        <>
          <Pressable
            accessible={false}
            tabIndex={-1}
            style={styles.ring}
            onPress={(event) => {
              const point = pressPoint(event);
              const x = point.x - center;
              const y = point.y - center;
              const radius = Math.hypot(x, y);
              if (radius > center) {
                onToggle();
                return;
              }
              if (!Number.isFinite(radius) || radius < 48) return;
              const angle = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
              const direction = Math.round(angle / 72) % directions.length;
              const action = actions[direction];
              if (action && !action.disabled) action.press();
            }}
          >
            <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
              {directions.map((angle) => {
                const point = wheelPoint(angle + 36, 85);
                return (
                  <View
                    key={angle}
                    style={[styles.divider, {
                      left: point.x - 1, top: point.y - 35, transform: [{ rotate: `${angle + 36}deg` }],
                    }]}
                  />
                );
              })}
              <View style={styles.hub} />
            </View>
          </Pressable>
          {actions.map((action, index) => {
            const point = wheelPoint(directions[index], 83);
            return (
              <Pressable
                key={action.name}
                accessibilityRole="button"
                accessibilityLabel={action.name}
                accessibilityState={{ disabled: action.disabled }}
                disabled={action.disabled}
                onPress={action.press}
                style={({ pressed }) => [
                  styles.sector, { left: point.x - 32, top: point.y - 30 },
                  action.disabled && styles.disabled, pressed && styles.pressed,
                ]}
              >
                <Icon accessible={false} name={action.icon} size={20} color={action.color || tone.text} />
                <Text numberOfLines={1} maxFontSizeMultiplier={1.25} style={[styles.sectorText, { color: action.color || tone.text }]}>{action.label}</Text>
              </Pressable>
            );
          })}
        </>
      )}
    </View>
  );
}

export function RemoteWindow({
  deviceId, epoch, onClose,
}: {
  deviceId: string;
  epoch?: number;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(false);
  const [menu, setMenu] = useState<{ revision?: string }>();
  const size = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const request = useCallback((method: string, args?: Record<string, unknown>) => {
    if (connection.state.activeDeviceId !== deviceId || connection.state.connectionEpoch !== epoch)
      return Promise.reject(Error("当前远程连接已变化"));
    return connection.requestToDevice(deviceId, method, args);
  }, [deviceId, epoch]);
  const { frame, error, busy, click } = useRemoteWindow(`${deviceId}:${epoch}`, request);
  const expanded = !!menu && (!menu.revision || menu.revision === frame?.revision);
  const closeMenu = () => setMenu(undefined);
  const ratio = frame ? frame.width / frame.height : 16 / 9;
  const width = Math.max(1, Math.min(
    size.width - insets.left - insets.right - 16,
    (size.height - insets.top - insets.bottom - 56) * ratio,
  )) * (zoom ? 1.8 : 1);
  const height = width / ratio;
  const deviceName = connection.state.devices?.find((item) => item.id === deviceId)?.name || "远程电脑";
  const zoomName = zoom ? "适应屏幕" : "放大";
  const approvalAction = (allow: boolean): WheelAction => {
    const box = frame?.actions?.find((item) => item.allow === allow);
    const label = allow ? "允许一次" : "拒绝";
    return {
      label, name: label, icon: allow ? "checkmark-outline" : "ban-outline",
      color: allow ? tone.allow : undefined,
      disabled: busy || !box,
      press: () => {
        if (!box) return;
        closeMenu();
        void click(box.x + box.width / 2, box.y + box.height / 2);
      },
    };
  };
  const actions: WheelAction[] = [
    { label: "退出全屏", name: "退出全屏", icon: "contract-outline", press: onClose },
    approvalAction(true),
    { label: zoomName, name: zoomName, icon: zoom ? "scan-outline" : "search-outline", disabled: !frame,
      press: () => { setZoom(!zoom); closeMenu(); } },
    { label: "断开连接", name: "断开本次连接", icon: "unlink-outline", color: tone.disconnect,
      press: () => {
        onClose();
        void connection.disconnect(deviceId).catch(() => {});
      },
    },
    approvalAction(false),
  ];
  return (
    <Modal
      visible
      presentationStyle="fullScreen"
      supportedOrientations={["portrait", "portrait-upside-down", "landscape-left", "landscape-right"]}
      onRequestClose={expanded ? closeMenu : onClose}
    >
      <View accessibilityViewIsModal style={[styles.root, {
        paddingTop: insets.top, paddingBottom: insets.bottom,
        paddingLeft: insets.left, paddingRight: insets.right,
      }]}>
        <View style={styles.header}>
          <View style={[styles.statusDot, !!frame && styles.statusConnected]} />
          <Text numberOfLines={1} style={styles.device}>{deviceName}</Text>
          <Text numberOfLines={1} style={styles.status}>{frame ? "远程审批" : error ? "画面中断" : "连接中"}</Text>
        </View>
        {frame ? (
          <ScrollView style={styles.viewport} contentContainerStyle={styles.center}>
            <ScrollView horizontal contentContainerStyle={styles.center}>
              <Pressable accessible={false} tabIndex={-1} disabled={busy || expanded} onPress={(event) => {
                const point = pressPoint(event);
                void click(point.x / (point.width ?? width), point.y / (point.height ?? height));
              }}>
                <View pointerEvents="none">
                  <Image
                    source={{ uri: frame.image }}
                    accessibilityLabel="电脑的 Lumo 审批窗口画面"
                    style={{ width, height }}
                    resizeMode="contain"
                  />
                </View>
              </Pressable>
            </ScrollView>
          </ScrollView>
        ) : (
          <View style={[styles.viewport, styles.center]}>
            <Text style={styles.feedback} accessibilityRole={error ? "alert" : undefined}>
              {error || "正在连接审批窗口…"}
            </Text>
          </View>
        )}
        {!!error && !!frame && <Text style={styles.feedback} accessibilityRole="alert">{error}</Text>}
        {expanded && (
          <Pressable
            accessible={false}
            tabIndex={-1}
            importantForAccessibility="no"
            onPress={closeMenu}
            style={styles.backdrop}
          />
        )}
        <View pointerEvents="box-none" style={[styles.controls, {
          right: insets.right + 12,
          bottom: insets.bottom + 12,
        }]}>
          <RemoteControls
            expanded={expanded}
            onToggle={expanded ? closeMenu : () => setMenu({ revision: frame?.revision })}
            actions={actions}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: tone.stage },
  header: { height: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 },
  device: { color: tone.text, fontSize: 14, fontWeight: "600", flexShrink: 1 },
  status: { color: tone.muted, fontSize: 12 },
  statusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: tone.muted },
  statusConnected: { backgroundColor: tone.connected },
  viewport: { flex: 1 },
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  feedback: { color: tone.muted, fontSize: 14, textAlign: "center", padding: 12 },
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: "rgba(0,0,0,0.18)" },
  controls: { position: "absolute" },
  wheel: { width: wheelSize, height: wheelSize },
  ring: { ...StyleSheet.absoluteFillObject, borderRadius: center, borderWidth: 1, borderColor: tone.border, backgroundColor: tone.ring },
  divider: { position: "absolute", width: 1, height: 70, backgroundColor: tone.line },
  hub: { position: "absolute", left: 72, top: 72, width: 94, height: 94, borderRadius: 48, borderWidth: 1, borderColor: tone.line, backgroundColor: tone.center },
  toggle: {
    position: "absolute", top: 94, left: 94, width: 52, height: 52, borderRadius: 26,
    borderWidth: 1, borderColor: tone.border, backgroundColor: tone.ring,
    alignItems: "center", justifyContent: "center", zIndex: 1,
  },
  toggleOpen: { borderColor: tone.line },
  sector: {
    position: "absolute", width: 64, height: 60, borderRadius: 16,
    alignItems: "center", justifyContent: "center", gap: 4,
  },
  sectorText: { fontSize: 12, fontWeight: "500" },
  pressed: { backgroundColor: tone.border },
  disabled: { opacity: 0.4 },
});
