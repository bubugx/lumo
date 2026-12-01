import React from "react";
import { View, Text } from "react-native";
import { projectGroups } from "@lumo/protocol/project-groups";
import type { MobileSession, Snapshot } from "./connection-types";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { colors } from "./mobile-theme";
import { styles } from "./mobile-styles";
export type SessionFilter = "all" | "active" | "archived";
export function filterSessions(
  sessions: MobileSession[],
  filter: SessionFilter,
  query = "",
  workspaces: Snapshot["workspaces"] = [],
  includeArchived = false,
) {
  const search = query.trim().toLocaleLowerCase();
  const projectNames = new Map(workspaces.map(project => [project.id, project.name.toLocaleLowerCase()]));
  return sessions.filter(
    (session) =>
      (filter === "archived"
        ? !!session.archivedAt
        : filter === "active"
          ? !session.archivedAt &&
            (!!session.busy ||
              ["thinking", "approval"].includes(session.status))
          : includeArchived || !session.archivedAt) &&
      (session.name.toLocaleLowerCase().includes(search) ||
        (projectNames.get(session.workspaceId) ?? "未关联项目").includes(search)),
  );
}
export function SessionFilters({
  value,
  onChange,
}: {
  value: SessionFilter;
  onChange: (value: SessionFilter) => void;
}) {
  return (
    <View style={styles.sessionFilters}>
      {(["all", "active", "archived"] as const).map((filter) => (
        <Pressable
          key={filter}
          accessibilityRole="button"
          accessibilityLabel={
            filter === "all"
              ? "全部"
              : filter === "active"
                ? "进行中"
                : "已归档"
          }
          accessibilityState={{ selected: value === filter }}
          onPress={() => onChange(filter)}
          style={[
            styles.sessionFilter,
            value === filter && styles.filterActive,
          ]}
        >
          <Text
            style={[
              styles.filterText,
              value === filter && { color: colors.text },
            ]}
          >
            {filter === "all"
              ? "全部"
              : filter === "active"
                ? "进行中"
                : "已归档"}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
export function SessionList({
  sessions,
  workspaces,
  selected,
  connected,
  onOpen,
  empty = "还没有会话",
}: {
  sessions: MobileSession[];
  workspaces: Snapshot["workspaces"];
  selected: string;
  connected: boolean;
  onOpen: (session: MobileSession) => void;
  empty?: string;
}) {
  const { groups, unassigned } = projectGroups(
    workspaces,
    sessions,
    (session) =>
      !!session.busy || ["thinking", "approval"].includes(session.status),
    (session) => session.messages.at(-1)?.time || session.created,
  );
  const all = [
    ...groups.filter((group) => group.sessions.length),
    ...(unassigned.length
      ? [{ workspace: { id: "", name: "未关联项目" }, sessions: unassigned }]
      : []),
  ];
  return (
    <View>
      {all.map((group) => (
        <View key={group.workspace.id}>
          <Text style={styles.sessionGroup}>{group.workspace.name}</Text>
          {group.sessions.map((session) => {
            const approval = session.status === "approval" || !!session.pendingApprovals?.length;
            const running = !approval && (!!session.busy || session.status === "thinking");
            return (
            <Pressable
              key={session.id}
              accessibilityRole="button"
              accessibilityLabel={`打开会话：${session.name}`}
              accessibilityState={{
                selected: session.id === selected,
                disabled: !connected,
              }}
              disabled={!connected}
              style={[
                styles.sheetOption,
                session.id === selected && {
                  backgroundColor: colors.brandSoft,
                },
              ]}
              onPress={() => onOpen(session)}
            >
              <Ionicons
                name="chatbubble-outline"
                size={18}
                color={colors.muted}
              />
              <Text numberOfLines={1} style={styles.sheetOptionText}>
                {session.pinnedAt ? "置顶 · " : ""}
                {session.name}
              </Text>
              {(approval || running) && (
                <Text accessibilityLabel={approval ? "等待授权" : "正在执行"} style={{
                  fontSize: 11, color: approval ? "#875513" : colors.secondary,
                  backgroundColor: approval ? "#fbf1e2" : colors.rail, borderRadius: 5,
                  paddingHorizontal: 6, paddingVertical: 3,
                }}>{approval ? "待授权" : "执行中"}</Text>
              )}
              {session.id === selected && (
                <Ionicons name="checkmark" size={18} color={colors.accent} />
              )}
            </Pressable>
          ); })}
        </View>
      ))}
      {!sessions.length && <Text style={styles.empty}>{empty}</Text>}
    </View>
  );
}
