import React from "react";
import { View, Text } from "react-native";
import { Glass, Action } from "./MobileControls";
import { DeviceList } from "./DeviceList";
import { PairingDelegation } from "./PairingDelegation";
import { deviceLayout as d } from "./device-layout";
import type { ConnectionState, SavedDevice } from "./connection-types";
import { canControlDesktop } from "./device-connections";
interface Props {
  state: ConnectionState;
  connected: boolean;
  busy: boolean;
  uploading: boolean;
  expandedDeviceId?: string;
  onReconnect: () => void;
  onDisconnect: () => void;
  onScan: () => void;
  onSelect: (device: SavedDevice) => void;
  onMore: (device: SavedDevice, anchor: View) => void;
}
export function DevicePage({
  state,
  connected,
  busy,
  uploading,
  expandedDeviceId,
  onReconnect,
  onDisconnect,
  onScan,
  onSelect,
  onMore,
}: Props) {
  const device = state.devices?.find(({ id }) => id === state.activeDeviceId);
  const restricted = state.snapshot.capabilities?.includes("approval_only_v1");
  const paired = !!(device || state.pairing);
  const canDisconnect = connected || state.status === "connecting" || state.status === "waiting";
  return (
    <Glass style={[d.card, { marginTop: 0 }]}>
      <View style={d.row}>
        <Text style={d.title}>
          {connected
            ? "电脑已连接"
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
            ? connected && device
              ? `当前设备 · ${device.name}`
              : device?.paused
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
        devices={state.devices || []}
        activeId={state.activeDeviceId}
        expandedId={expandedDeviceId}
        disabled={busy || uploading}
        onSelect={onSelect}
        onMore={onMore}
      />
      {connected && !canControlDesktop(state) && (
        <Text style={d.caption}>请在这台电脑的「移动端连接」确认桌面配对。</Text>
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
