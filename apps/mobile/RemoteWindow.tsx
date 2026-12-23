import { useCallback, useState } from "react";
import {
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { screenKeys } from "@lumo/protocol/remote-types";
import { useRemoteWindow } from "@lumo/ui/remote-window";
import { connection } from "./connection";

const tone = {
  stage: "#19191d",
  ring: "#28282e",
  center: "#202026",
  border: "#51505a",
  text: "#f3f1f6",
  muted: "#c5c2cd",
  allow: "#dacdff",
  connected: "#9ad9b8",
};

function pressPoint(event: GestureResponderEvent) {
  if (Platform.OS !== "web")
    return { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY };
  const target = event.currentTarget as unknown as HTMLElement;
  const pointer = event.nativeEvent as unknown as MouseEvent;
  const rect = target.getBoundingClientRect();
  return {
    x: pointer.clientX - rect.left,
    y: pointer.clientY - rect.top,
    width: rect.width,
    height: rect.height,
  };
}

const pointerModes = { double: "双击", right: "右键", move: "移动", drag: "拖动" };

function ScreenButton({
  label,
  active,
  disabled,
  onPress,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.screenButton,
        (pressed || active) && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Text numberOfLines={1} style={[styles.screenLabel, active && styles.active]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function RemoteWindow({
  deviceId,
  epoch,
  onClose,
}: {
  deviceId: string;
  epoch?: number;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(false);
  const [mode, setMode] = useState<
    | keyof typeof pointerModes
    | { x: number; y: number; submit: ReturnType<typeof useRemoteWindow>["input"] }
  >();
  const selectedMode = typeof mode === "object" ? "drag" : mode;
  const hint =
    typeof mode === "object"
      ? "轻点终点"
      : mode === "drag"
        ? "轻点起点"
        : mode
          ? `轻点以${pointerModes[mode]}`
          : "远程桌面";
  const [text, setText] = useState("");
  const size = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const request = useCallback(
    (method: string, args?: Record<string, unknown>) => {
      if (
        connection.state.activeDeviceId !== deviceId ||
        connection.state.connectionEpoch !== epoch
      )
        return Promise.reject(Error("当前远程连接已变化"));
      return connection.requestToDevice(deviceId, method, args);
    },
    [deviceId, epoch],
  );
  const { frame, error, busy, input } = useRemoteWindow(`${deviceId}:${epoch}`, request);
  const sendText = async () => {
    if (text && (await input({ kind: "text", text }))) setText("");
  };
  const ratio = frame ? frame.width / frame.height : 16 / 9;
  const width =
    Math.max(
      1,
      Math.min(
        size.width - insets.left - insets.right - 16,
        (size.height - insets.top - insets.bottom - 148) * ratio,
      ),
    ) * (zoom ? 1.8 : 1);
  const height = width / ratio;
  const deviceName =
    connection.state.devices?.find((item) => item.id === deviceId)?.name || "远程电脑";
  const zoomName = zoom ? "适应屏幕" : "放大";
  return (
    <Modal
      visible
      presentationStyle="fullScreen"
      supportedOrientations={[
        "portrait",
        "portrait-upside-down",
        "landscape-left",
        "landscape-right",
      ]}
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "height" : undefined}
        accessibilityViewIsModal
        style={[
          styles.root,
          {
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
      >
        <View style={styles.header}>
          <View style={[styles.statusDot, !!frame && styles.statusConnected]} />
          <Text numberOfLines={1} style={styles.device}>
            {deviceName}
          </Text>
          <Text numberOfLines={1} style={styles.status}>
            {frame ? (busy ? "操作中…" : hint) : error ? "画面中断" : "连接中"}
          </Text>
          <ScreenButton label={zoomName} disabled={!frame} onPress={() => setZoom(!zoom)} />
          <ScreenButton label="退出全屏" onPress={onClose} />
        </View>
        {frame ? (
          <ScrollView style={styles.viewport} contentContainerStyle={styles.center}>
            <ScrollView horizontal contentContainerStyle={styles.center}>
              <Pressable
                accessible={false}
                tabIndex={-1}
                disabled={busy}
                onPress={(event) => {
                  const point = pressPoint(event);
                  const x = point.x / (point.width ?? width);
                  const y = point.y / (point.height ?? height);
                  if (mode === "drag") {
                    // The host must validate the frame where the drag began.
                    setMode({ x, y, submit: input });
                    return;
                  }
                  if (typeof mode === "object")
                    void mode.submit({ kind: "drag", x: mode.x, y: mode.y, toX: x, toY: y });
                  else void input({ kind: mode ?? "click", x, y });
                  setMode(undefined);
                }}
              >
                <View pointerEvents="none">
                  <Image
                    source={{ uri: frame.image }}
                    accessibilityLabel="远程电脑桌面"
                    fadeDuration={0}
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
              {error || "正在连接电脑桌面…"}
            </Text>
          </View>
        )}
        {!!error && !!frame && (
          <Text style={styles.feedback} accessibilityRole="alert">
            {error}
          </Text>
        )}
        {frame && (
          <View style={styles.screenTools}>
            <ScrollView
              horizontal
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.screenRow}
            >
              {(Object.keys(pointerModes) as (keyof typeof pointerModes)[]).map((key) => (
                <ScreenButton
                  key={key}
                  label={pointerModes[key]}
                  active={selectedMode === key}
                  disabled={busy}
                  onPress={() => setMode(selectedMode === key ? undefined : key)}
                />
              ))}
              <ScreenButton
                label="向上滚动"
                disabled={busy}
                onPress={() => void input({ kind: "scroll", delta: 3 })}
              />
              <ScreenButton
                label="向下滚动"
                disabled={busy}
                onPress={() => void input({ kind: "scroll", delta: -3 })}
              />
              {(Object.keys(screenKeys) as (keyof typeof screenKeys)[]).map((key) => (
                <ScreenButton
                  key={key}
                  label={screenKeys[key]}
                  disabled={busy}
                  onPress={() => void input({ kind: "key", key })}
                />
              ))}
            </ScrollView>
            <View style={styles.screenRow}>
              <TextInput
                style={styles.screenInput}
                accessibilityLabel="发送到电脑的文字"
                placeholder="发送到电脑的文字"
                placeholderTextColor={tone.muted}
                maxLength={256}
                value={text}
                editable={!busy}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={setText}
                onSubmitEditing={() => void sendText()}
                returnKeyType="send"
              />
              <ScreenButton
                label="发送文字"
                disabled={busy || !text}
                onPress={() => void sendText()}
              />
            </View>
          </View>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: tone.stage },
  header: { height: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 },
  device: { color: tone.text, fontSize: 14, fontWeight: "600", flexShrink: 1 },
  status: { color: tone.muted, fontSize: 12, marginRight: "auto" },
  statusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: tone.muted },
  statusConnected: { backgroundColor: tone.connected },
  screenTools: { backgroundColor: tone.center, height: 96, paddingBottom: 4 },
  screenRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, gap: 4 },
  screenButton: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 8,
    borderRadius: 8,
    justifyContent: "center",
    alignItems: "center",
  },
  screenLabel: { color: tone.text, fontSize: 14 },
  active: { color: tone.allow, fontWeight: "700" },
  screenInput: {
    flex: 1,
    minWidth: 0,
    height: 40,
    borderRadius: 8,
    paddingHorizontal: 10,
    backgroundColor: tone.ring,
    color: tone.text,
    fontSize: 16,
  },
  viewport: { flex: 1 },
  center: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  feedback: { color: tone.muted, fontSize: 14, textAlign: "center", padding: 12 },
  pressed: { backgroundColor: tone.border },
  disabled: { opacity: 0.4 },
});
