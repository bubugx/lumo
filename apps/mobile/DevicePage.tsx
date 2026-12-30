import { connectionMessage, localize, mobileDeviceLabel } from "./mobile-copy";
import React from "react";
import { View, Text } from "react-native";
import { Glass, Action } from "./MobileControls";
import { DeviceList } from "./DeviceList";
import { PairingDelegation } from "./PairingDelegation";
import { useDeviceLayout } from "./device-layout";
import type { ConnectionState, SavedDevice } from "./connection-types";
interface Props {
  state: ConnectionState;
  visible?: boolean;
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
  visible = true,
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
  const d = useDeviceLayout();
  const device = state.devices?.find(({ id }) => id === state.activeDeviceId);
  const restricted = state.snapshot.capabilities?.includes("approval_only_v1");
  const paired = !!(device || state.pairing);
  const canDisconnect = connected || state.status === "connecting" || state.status === "waiting";
  return (
    <Glass style={[d.card, { marginTop: 0 }]}>
      <View style={d.row}>
        <Text style={d.title}>
          {connected
            ? localize("电脑已连接", "Computer connected")
            : state.status === "waiting"
              ? localize("等待电脑响应", "Waiting for computer response")
              : device?.paused
                ? localize("已断开连接", "Disconnected")
                : localize("连接一台电脑", "Connect a computer")}
        </Text>
        <Action
          title={
            paired ? localize("添加设备", "Add device") : localize("扫码连接", "Scan to connect")
          }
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
              ? localize("当前设备 · {1}", "Current device · {1}", mobileDeviceLabel(device))
              : device?.paused
                ? localize(
                    "配对已保存，点击重新连接即可恢复",
                    "Pairing saved. Tap Reconnect to restore the connection.",
                  )
                : localize("配对已保存", "Pairing saved")
            : localize(
                "在电脑端「设备与协作」生成二维码，扫码后确认。",
                "Generate a QR code under Devices & Collaboration on the computer, then scan and confirm it.",
              )}
        </Text>
        {paired &&
          (canDisconnect ? (
            <Action
              title={localize("断开本次连接", "Disconnect")}
              accessibilityLabel={localize("断开本次连接", "Disconnect this session")}
              secondary
              disabled={busy}
              onPress={onDisconnect}
            />
          ) : (
            <Action
              title={localize("重新连接", "Reconnect")}
              secondary
              disabled={busy}
              onPress={onReconnect}
            />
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
      {!restricted && state.authorization !== "revoked" && (
        <PairingDelegation key={state.activeDeviceId} state={state} visible={visible} />
      )}
      {state.error && (
        <Text style={d.error} accessibilityRole="alert">
          {connectionMessage(state.error)}
        </Text>
      )}
    </Glass>
  );
}
