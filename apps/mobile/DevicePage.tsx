import React from "react";
import { View, Text, Pressable, Platform } from "react-native";
import { Glass, Action } from "./MobileControls";
import { DeviceList } from "./DeviceList";
import { DeviceCoordination } from "./DeviceCoordination";
import { RemoteAvailabilityCard } from "./RemoteAvailabilityCard";
import { deviceLayout as d } from "./device-layout";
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
      <Glass style={[d.card, { marginTop: 0 }]}>
        <View style={d.row}>
          <Text style={d.title}>
            {connected
              ? "你的桌面，已连接"
              : state.status === "waiting"
                ? "等待电脑响应"
                : "连接一台电脑"}
          </Text>
          <Action
            compact
            title={state.pairing ? "添加设备" : "扫码连接"}
            icon="scan-outline"
            secondary={!!state.pairing}
            disabled={busy}
            onPress={onScan}
          />
        </View>
        <View style={d.row}>
          <Text style={d.caption}>
            {state.pairing
              ? "配对已保存 · 断线后自动恢复"
              : "在电脑端「设备与协作」生成二维码，扫码后确认。"}
          </Text>
          {state.pairing && state.status !== "connected" && (
            <Action
              compact
              title="重新连接"
              secondary
              disabled={busy}
              onPress={onReconnect}
            />
          )}
        </View>
        <DeviceList
          compact
          devices={state.devices || []}
          activeId={state.activeDeviceId}
          disabled={busy || uploading}
          onSelect={onSelect}
          onManage={onManage}
        />
        {state.error && (
          <Text style={d.error} accessibilityRole="alert">
            {state.error}
          </Text>
        )}
      </Glass>
      <RemoteAvailabilityCard key={state.activeDeviceId} state={state} />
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
