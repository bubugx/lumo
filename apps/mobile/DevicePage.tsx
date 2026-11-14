import React from "react";
import { View, Text, Pressable, Platform } from "react-native";
import { Glass, Action } from "./MobileControls";
import { DeviceList } from "./DeviceList";
import { DeviceCoordination } from "./DeviceCoordination";
import { styles } from "./mobile-styles";
import type { ConnectionState, SavedDevice } from "./connection-types";
import type { useAndroidUpdate } from "./client-updates";
interface Props {
  state: ConnectionState;
  connected: boolean;
  busy: boolean;
  uploading: boolean;
  appUpdate: ReturnType<typeof useAndroidUpdate>;
  onReconnect: () => void;
  onScan: () => void;
  onSelect: (device: SavedDevice) => void;
  onManage: (device: SavedDevice) => void;
  onOpenTask: (deviceId: string, sessionId: string) => void;
}
export function DevicePage({
  state,
  connected,
  busy,
  uploading,
  appUpdate,
  onReconnect,
  onScan,
  onSelect,
  onManage,
  onOpenTask,
}: Props) {
  return (
    <>
      <Glass style={styles.deviceCard}>
        <Text style={styles.welcomeTitle}>
          {connected
            ? "你的桌面，已连接"
            : state.status === "waiting"
              ? "请在电脑上确认连接"
              : "连接一台电脑"}
        </Text>
        <Text style={styles.body}>
          {state.pairing
            ? "配对已保存，重启和断线后会自动恢复。"
            : "在电脑端「设置 → 设备与协作」生成二维码，首次扫码后在电脑上确认。"}
        </Text>
        <View style={{ flexDirection: "row", gap: 10 }}>
          {state.pairing && state.status === "offline" && (
            <View style={{ flex: 1 }}>
              <Action title="重新连接" disabled={busy} onPress={onReconnect} />
            </View>
          )}
          <View style={{ flex: 1 }}>
            <Action
              title={state.pairing ? "添加设备" : "扫码连接"}
              icon="scan-outline"
              secondary={!!state.pairing}
              disabled={busy}
              onPress={onScan}
            />
          </View>
        </View>
        <DeviceList
          devices={state.devices || []}
          activeId={state.activeDeviceId}
          disabled={busy || uploading}
          onSelect={onSelect}
          onManage={onManage}
        />
        {state.error && (
          <Text style={styles.error} accessibilityRole="alert">
            {state.error}
          </Text>
        )}
      </Glass>
      <DeviceCoordination state={state} onOpenTask={onOpenTask} />
      {Platform.OS === "android" && (
        <View style={{ gap: 8, marginTop: 16 }}>
          {appUpdate.update ? (
            <Action
              title={`下载 Android ${appUpdate.update.version} 更新`}
              onPress={() => void appUpdate.download()}
            />
          ) : (
            <Pressable
              onPress={() => void appUpdate.check()}
              disabled={appUpdate.checking}
            >
              <Text style={styles.smallMuted}>
                v{appUpdate.current} ·{" "}
                {appUpdate.checking ? "正在检查…" : "检查更新"}
              </Text>
            </Pressable>
          )}
          {!!appUpdate.message && (
            <Text style={styles.smallMuted}>{appUpdate.message}</Text>
          )}
        </View>
      )}
    </>
  );
}
