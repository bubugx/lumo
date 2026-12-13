import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { ConnectionState } from "./connection-types";
import { connection } from "./connection";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { colors } from "./mobile-theme";

export type DeviceMention = {
  deviceId: string;
  deviceName: string;
  workspaceId: string;
  agentId: string;
};

export function DeviceMentions({
  devices,
  selected,
  query,
  projectName,
  agentId,
  onSelect,
}: {
  devices: NonNullable<ConnectionState["devices"]>;
  selected: DeviceMention[];
  query: string;
  projectName: string;
  agentId?: string;
  onSelect: (target: DeviceMention) => void;
}) {
  const [choosingProject, setChoosingProject] = useState("");
  const candidates = devices.filter(
    (device) =>
      device.name.toLowerCase().includes(query.toLowerCase()) &&
      !selected.some((item) => item.deviceId === device.id),
  );
  const projectDevice = candidates.find((device) => device.id === choosingProject);
  const row = (
    id: string,
    label: string,
    detail: string,
    onPress: () => void,
    disabled = false,
  ) => (
    <Pressable
      key={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={s.row}
    >
      <Ionicons
        name={projectDevice ? "folder-outline" : "desktop-outline"}
        size={16}
        color={disabled ? colors.muted : colors.accent}
      />
      <Text numberOfLines={1} style={s.name}>
        {label}
      </Text>
      <Text numberOfLines={1} style={s.detail}>
        {detail}
      </Text>
    </Pressable>
  );
  return (
    <ScrollView keyboardShouldPersistTaps="always" style={s.list} accessibilityLabel="协作电脑建议">
      {projectDevice ? (
        <>
          {row("back", "返回电脑列表", "", () => setChoosingProject(""))}
          {connection.snapshotFor(projectDevice.id)?.snapshot.workspaces.map((project) => {
            const agents = connection.snapshotFor(projectDevice.id)?.snapshot.agents || [];
            const agent = agents.find((item) => item.id === agentId) || agents[0];
            return row(
              project.id,
              project.name,
              agent?.name || "",
              () =>
                onSelect({
                  deviceId: projectDevice.id,
                  deviceName: projectDevice.name,
                  workspaceId: project.id,
                  agentId: agent!.id,
                }),
              !agent,
            );
          })}
        </>
      ) : candidates.length ? (
        candidates.map((device) => {
          const snapshot = connection.snapshotFor(device.id)?.snapshot;
          const workspaces = snapshot?.workspaces || [];
          const agents = snapshot?.agents || [];
          const agent = agents.find((item) => item.id === agentId) || agents[0];
          const matches = workspaces.filter((item) => item.name === projectName);
          const project =
            matches.length === 1 ? matches[0] : workspaces.length === 1 ? workspaces[0] : undefined;
          const unavailable =
            device.status !== "connected"
              ? "离线"
              : !snapshot?.capabilities?.includes("device_tasks")
                ? "需要更新"
                : !workspaces.length
                  ? "缺少项目"
                  : !agent
                    ? "缺少 Agent"
                    : "";
          return row(
            device.id,
            "@" + device.name,
            unavailable || project?.name || "选择项目",
            () => {
              if (!project) {
                setChoosingProject(device.id);
                return;
              }
              onSelect({
                deviceId: device.id,
                deviceName: device.name,
                workspaceId: project.id,
                agentId: agent!.id,
              });
            },
            !!unavailable,
          );
        })
      ) : (
        <View style={s.row}>
          <Text style={s.detail}>没有匹配的电脑</Text>
        </View>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  list: {
    maxHeight: 142,
    flexGrow: 0,
    marginHorizontal: 5,
    marginBottom: 3,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  row: { minHeight: 44, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flex: 1, minWidth: 0, fontSize: 14, color: colors.text },
  detail: { maxWidth: "43%", color: colors.muted, fontSize: 12 },
});
