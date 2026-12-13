import React, { useId } from "react";
import { Platform, View, Text } from "react-native";
import { projectGroups } from "@lumo/protocol/project-groups";
import type { MobileSession, Snapshot } from "./connection-types";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { colors, navigationColors as nav } from "./mobile-theme";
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
  const projectNames = new Map(
    workspaces.map((project) => [project.id, project.name.toLocaleLowerCase()]),
  );
  return sessions.filter(
    (session) =>
      (filter === "archived"
        ? !!session.archivedAt
        : filter === "active"
          ? !session.archivedAt &&
            (!!session.busy || ["thinking", "approval"].includes(session.status))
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
          accessibilityLabel={filter === "all" ? "全部" : filter === "active" ? "进行中" : "已归档"}
          accessibilityState={{ selected: value === filter }}
          onPress={() => onChange(filter)}
          style={styles.sessionFilter}
        >
          <Text
            style={[
              styles.sessionFilterLabel,
              value === filter && styles.sessionFilterLabelSelected,
            ]}
          >
            {filter === "all" ? "全部" : filter === "active" ? "进行中" : "已归档"}
          </Text>
          {value === filter && <View style={styles.sessionFilterIndicator} />}
        </Pressable>
      ))}
    </View>
  );
}
const sessionStatuses = {
  approval: {
    label: "待授权",
    icon: "alert-circle-outline",
    color: "#805612",
    fill: "#fff2d9",
    size: 13,
  },
  running: { label: "执行中", icon: "ellipse", color: colors.mint, fill: colors.mintSoft, size: 7 },
  archived: {
    label: "已归档",
    icon: "archive-outline",
    color: nav.secondary,
    fill: nav.grouped,
    size: 12,
  },
} as const;

export function SessionList({
  sessions,
  workspaces,
  selected,
  connected,
  onOpen,
  onManage,
  empty = "还没有会话",
}: {
  sessions: MobileSession[];
  workspaces: Snapshot["workspaces"];
  selected: string;
  connected: boolean;
  onOpen: (session: MobileSession) => void;
  onManage?: (session: MobileSession) => void;
  empty?: string;
}) {
  const listId = useId();
  const { groups, unassigned } = projectGroups(
    workspaces,
    sessions,
    (session) => !!session.busy || ["thinking", "approval"].includes(session.status),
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
          <View style={styles.sessionGroupHeading}>
            <Ionicons name="folder-outline" size={14} color={nav.secondary} />
            <Text accessibilityRole="header" numberOfLines={2} style={styles.sessionGroup}>
              {group.workspace.name}
            </Text>
          </View>
          {group.sessions.map((session, index) => {
            const approval = session.status === "approval" || !!session.pendingApprovals?.length;
            const running = !!session.busy || session.status === "thinking";
            const status = approval
              ? sessionStatuses.approval
              : running
                ? sessionStatuses.running
                : session.archivedAt
                  ? sessionStatuses.archived
                  : undefined;
            const team = session.mode === "team";
            const description = [
              team ? "角色协作" : "普通会话",
              session.pinnedAt ? "已置顶" : "",
              status?.label,
            ]
              .filter(Boolean)
              .join("，");
            const descriptionId = `${listId}-${session.id}-description`;
            const selectedSession = session.id === selected;
            const iconColor = selectedSession ? nav.accent : nav.secondary;
            return (
              <View
                key={session.id}
                style={[
                  styles.sessionRow,
                  index > 0 && styles.sessionRowDivider,
                  selectedSession && styles.sessionRowSelected,
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`打开会话：${session.name}`}
                  accessibilityHint={description}
                  aria-describedby={Platform.OS === "web" ? descriptionId : undefined}
                  accessibilityState={{ selected: selectedSession }}
                  disabled={!connected}
                  style={styles.sessionOpen}
                  onPress={() => onOpen(session)}
                  onLongPress={onManage ? () => onManage(session) : undefined}
                >
                  <Ionicons
                    aria-hidden
                    name={team ? "people-outline" : "chatbubble-outline"}
                    size={16}
                    color={iconColor}
                  />
                  <Text
                    numberOfLines={1}
                    style={[styles.sessionName, selectedSession && { color: nav.accent }]}
                  >
                    {session.name}
                  </Text>
                  {!!session.pinnedAt && (
                    <Ionicons aria-hidden name="pin" size={12} color={nav.accent} />
                  )}
                  {status && (
                    <View
                      aria-hidden
                      style={[styles.sessionStatus, { backgroundColor: status.fill }]}
                    >
                      <Ionicons name={status.icon} size={status.size} color={status.color} />
                    </View>
                  )}
                </Pressable>
                {Platform.OS === "web" && (
                  <Text nativeID={descriptionId} style={{ display: "none" }}>
                    {description}
                  </Text>
                )}
                {onManage && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`管理会话：${session.name}`}
                    disabled={!connected}
                    style={styles.iconButton}
                    onPress={() => onManage(session)}
                  >
                    <Ionicons name="ellipsis-horizontal" size={16} color={iconColor} />
                  </Pressable>
                )}
              </View>
            );
          })}
        </View>
      ))}
      {!sessions.length && <Text style={styles.empty}>{empty}</Text>}
    </View>
  );
}
