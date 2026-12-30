import { localize } from "./mobile-copy";
import React, { useId } from "react";
import { Platform, View, Text } from "react-native";
import { projectGroups } from "@lumo/protocol/project-groups";
import type { MobileSession, Snapshot } from "./connection-types";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import {
  TaskIndicator,
  indicatorLabels,
  sessionActive,
  type TaskIndicators,
} from "./TaskIndicator";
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
          ? !session.archivedAt && sessionActive(session)
          : includeArchived || !session.archivedAt) &&
      (session.name.toLocaleLowerCase().includes(search) ||
        (
          projectNames.get(session.workspaceId) ?? localize("未关联项目", "No linked project")
        ).includes(search)),
  );
}
export function SessionFilters({
  value,
  onChange,
}: {
  value: SessionFilter;
  onChange: (value: SessionFilter) => void;
}) {
  const styles = useMobileStyles();
  return (
    <View style={styles.sessionFilters}>
      {(["all", "active", "archived"] as const).map((filter) => (
        <Pressable
          key={filter}
          accessibilityRole="button"
          accessibilityLabel={
            filter === "all"
              ? localize("全部", "All")
              : filter === "active"
                ? localize("进行中", "In progress")
                : localize("已归档", "Archived")
          }
          accessibilityState={{ selected: value === filter }}
          onPress={() => onChange(filter)}
          style={styles.sessionFilter}
        >
          <View style={styles.sessionFilterFace}>
            <Text
              style={[
                styles.sessionFilterLabel,
                value === filter && styles.sessionFilterLabelSelected,
              ]}
            >
              {filter === "all"
                ? localize("全部", "All")
                : filter === "active"
                  ? localize("进行中", "In progress")
                  : localize("已归档", "Archived")}
            </Text>
          </View>
          {value === filter && <View style={styles.sessionFilterIndicator} />}
        </Pressable>
      ))}
    </View>
  );
}
export function SessionList({
  sessions,
  indicators,
  workspaces,
  selected,
  connected,
  onOpen,
  onManage,
  onCreateInProject,
  showEmptyProjects = false,
  empty = localize("还没有会话", "No conversations yet"),
}: {
  sessions: MobileSession[];
  indicators: TaskIndicators;
  workspaces: Snapshot["workspaces"];
  selected: string;
  connected: boolean;
  onOpen: (session: MobileSession) => void;
  onManage?: (session: MobileSession) => void;
  onCreateInProject?: (projectId: string) => void;
  showEmptyProjects?: boolean;
  empty?: string;
}) {
  const { nav } = useMobileTheme();
  const styles = useMobileStyles();
  const listId = useId();
  const pinned = sessions
    .filter((session) => session.pinnedAt)
    .sort((a, b) => b.pinnedAt! - a.pinnedAt!);
  const { groups, unassigned } = projectGroups(
    workspaces,
    sessions.filter((session) => !session.pinnedAt),
    sessionActive,
    (session) => session.messages.at(-1)?.time || session.created,
  );
  const all = [
    ...(pinned.length
      ? [
          {
            key: "pinned",
            name: localize("置顶会话", "Pin conversation"),
            pinned: true,
            sessions: pinned,
            projectId: undefined,
          },
        ]
      : []),
    ...groups
      .filter((group) => showEmptyProjects || group.sessions.length)
      .map(({ workspace, sessions }) => ({
        key: `project:${workspace.id}`,
        name: workspace.name,
        pinned: false,
        sessions,
        projectId: workspace.id,
      })),
    ...(unassigned.length
      ? [
          {
            key: "unassigned",
            name: localize("未关联项目", "No linked project"),
            pinned: false,
            sessions: unassigned,
            projectId: undefined,
          },
        ]
      : []),
  ];
  return (
    <View>
      {all.map(({ projectId, ...group }) => (
        <View key={group.key}>
          <View
            style={[
              styles.sessionGroupHeading,
              projectId && onCreateInProject ? styles.sessionProjectHeading : undefined,
            ]}
          >
            <Ionicons
              name={group.pinned ? "pin" : "folder-outline"}
              size={14}
              color={nav.secondary}
            />
            <Text
              accessibilityRole="header"
              numberOfLines={projectId && onCreateInProject ? 1 : 2}
              style={styles.sessionGroup}
            >
              {group.name}
            </Text>
            {projectId && onCreateInProject && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={localize(
                  "在项目 {1} 中新建会话",
                  "Start a conversation in {1}",
                  group.name,
                )}
                disabled={!connected}
                style={[styles.iconButton, styles.sessionProjectAction]}
                onPress={() => onCreateInProject(projectId)}
              >
                <Ionicons name="add" size={19} color={nav.accent} />
              </Pressable>
            )}
          </View>
          {group.sessions.map((session, index) => {
            const indicator = indicators.session(session);
            const status = indicators.isViewed(indicator) ? undefined : indicator;
            const team = session.mode === "team";
            const description = [
              team ? localize("角色协作", "Team") : localize("普通会话", "Standard conversation"),
              session.pinnedAt ? localize("已置顶", "Pinned") : "",
              status
                ? indicatorLabels[status.kind]
                : session.archivedAt
                  ? localize("已归档", "Archived")
                  : "",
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
                  accessibilityLabel={localize(
                    "打开会话：{1}",
                    "Open conversation: {1}",
                    session.name,
                  )}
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
                  {status && <TaskIndicator kind={status.kind} />}
                  {!!session.archivedAt && (
                    <View
                      aria-hidden
                      style={[styles.sessionStatus, { backgroundColor: nav.grouped }]}
                    >
                      <Ionicons name="archive-outline" size={12} color={nav.secondary} />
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
                    accessibilityLabel={localize(
                      "管理会话：{1}",
                      "Manage conversation: {1}",
                      session.name,
                    )}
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
      {!all.length && <Text style={styles.empty}>{empty}</Text>}
    </View>
  );
}
