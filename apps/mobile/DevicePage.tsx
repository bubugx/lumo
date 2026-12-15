import React from "react";
import { View, Text } from "react-native";
import { Glass, Action } from "./MobileControls";
import { DeviceList } from "./DeviceList";
import { PairingDelegation } from "./PairingDelegation";
import { deviceLayout as d } from "./device-layout";
import type { ConnectionState, SavedDevice } from "./connection-types";
interface Props {
  state: ConnectionState;
  connected: boolean;
  busy: boolean;
  uploading: boolean;
  onReconnect: () => void;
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
  onScan,
  onSelect,
  onManage,
}: Props) {
  return (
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
          <Action compact title="重新连接" secondary disabled={busy} onPress={onReconnect} />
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
      <PairingDelegation key={state.activeDeviceId} state={state} />
      {state.error && (
        <Text style={d.error} accessibilityRole="alert">
          {state.error}
        </Text>
      )}
    </Glass>
  );
}
