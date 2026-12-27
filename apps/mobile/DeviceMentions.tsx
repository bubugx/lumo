import { localize } from "./mobile-copy";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ConnectionState } from "./connection-types";
import { connection } from "./connection";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";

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
  const { colors } = useMobileTheme();
  const s = useStyles();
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
    <View
      style={s.list}
      accessibilityLabel={localize("协作电脑建议", "Collaboration computer suggestions")}
    >
      {projectDevice ? (
        <>
          {row("back", localize("返回电脑列表", "Back to computer list"), "", () =>
            setChoosingProject(""),
          )}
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
              ? localize("离线", "Offline")
              : !snapshot?.capabilities?.includes("device_tasks")
                ? localize("需要更新", "Update required")
                : !workspaces.length
                  ? localize("缺少项目", "Project missing")
                  : !agent
                    ? localize("缺少 Agent", "Agent missing")
                    : "";
          return row(
            device.id,
            "@" + device.name,
            unavailable || project?.name || localize("选择项目", "Choose a project"),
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
          <Text style={s.detail}>{localize("没有匹配的电脑", "No matching computers")}</Text>
        </View>
      )}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  list: {
    marginHorizontal: 5,
    marginBottom: 3,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  row: { minHeight: 44, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flex: 1, minWidth: 0, fontSize: 14, color: colors.text },
  detail: { maxWidth: "43%", color: colors.muted, fontSize: 12 },
}));
