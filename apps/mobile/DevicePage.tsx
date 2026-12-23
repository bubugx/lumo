import React, { useEffect, useState } from "react";
import { AppState, View, Text } from "react-native";
import { Glass, Action } from "./MobileControls";
import { DeviceList } from "./DeviceList";
import { PairingDelegation } from "./PairingDelegation";
import { deviceLayout as d } from "./device-layout";
import type { ConnectionState, SavedDevice } from "./connection-types";
import { RemoteWindow } from "./RemoteWindow";
interface Props {
  state: ConnectionState;
  connected: boolean;
  busy: boolean;
  uploading: boolean;
  onReconnect: () => void;
  onDisconnect: () => void;
  onScan: () => void;
  onSelect: (device: SavedDevice) => void;
  onManage: (device: SavedDevice) => void;
}
export function DevicePage({
  state,
  connected,
  busy,
  uploading,
  onReconnect,
  onDisconnect,
  onScan,
  onSelect,
  onManage,
}: Props) {
  const device = state.devices?.find(({ id }) => id === state.activeDeviceId);
  const screenEnabled = connected && !!state.snapshot.capabilities?.includes("remote_screen_v1");
  const restricted = state.snapshot.capabilities?.includes("approval_only_v1");
  const [viewer, setViewer] = useState<{ id: string; epoch?: number }>();
  const viewerCurrent =
    viewer && screenEnabled && viewer.id === device?.id && viewer.epoch === state.connectionEpoch;
  useEffect(() => {
    if (!viewerCurrent) setViewer(undefined);
  }, [viewerCurrent]);
  useEffect(() => {
    if (!viewer) return;
    const subscription = AppState.addEventListener("change", (status) => {
      if (status !== "active") setViewer(undefined);
    });
    return () => subscription.remove();
  }, [viewer]);
  const paired = !!(device || state.pairing);
  const canDisconnect = connected || state.status === "connecting" || state.status === "waiting";
  return (
    <Glass style={[d.card, { marginTop: 0 }]}>
      <View style={d.row}>
        <Text style={d.title}>
          {connected
            ? "你的桌面，已连接"
            : state.status === "waiting"
              ? "等待电脑响应"
              : device?.paused
                ? "已断开连接"
                : "连接一台电脑"}
        </Text>
        <Action
          compact
          title={paired ? "添加设备" : "扫码连接"}
          icon="scan-outline"
          secondary={paired}
          disabled={busy}
          onPress={onScan}
        />
      </View>
      <View style={d.row}>
        <Text style={d.caption}>
          {paired
            ? device?.paused
              ? "配对已保存，点击重新连接即可恢复"
              : "配对已保存"
            : "在电脑端「设备与协作」生成二维码，扫码后确认。"}
        </Text>
        {paired &&
          (canDisconnect ? (
            <Action compact title="断开本次连接" secondary disabled={busy} onPress={onDisconnect} />
          ) : (
            <Action compact title="重新连接" secondary disabled={busy} onPress={onReconnect} />
          ))}
      </View>
      <DeviceList
        compact
        devices={state.devices || []}
        activeId={state.activeDeviceId}
        disabled={busy || uploading}
        onSelect={onSelect}
        onManage={onManage}
      />
      {screenEnabled && device && (
        <Action
          title="控制电脑桌面"
          onPress={() => setViewer({ id: device.id, epoch: state.connectionEpoch })}
        />
      )}
      {viewerCurrent && (
        <RemoteWindow
          deviceId={viewer.id}
          epoch={viewer.epoch}
          onClose={() => setViewer(undefined)}
        />
      )}
      {connected && restricted && !screenEnabled && (
        <Text style={d.caption}>
          请在被控电脑上开启桌面控制。如没有此选项，请更新电脑上的 Lumo。
        </Text>
      )}
      {!restricted && <PairingDelegation key={state.activeDeviceId} state={state} />}
      {state.error && (
        <Text style={d.error} accessibilityRole="alert">
          {state.error}
        </Text>
      )}
    </Glass>
  );
}
