import { localize } from "./mobile-copy";
import React, { useId, useState } from "react";
import { Platform, View, Text } from "react-native";
import { projectGroups } from "@lumo/protocol/project-groups";
import type { MobileSession, Snapshot } from "./connection-types";
import { Pressable } from "./MobileControls";
import { MobileTabs } from "./MobileTabs";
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
export type TeamConversations = {
  deviceId: string | undefined;
  rooms: { id: string; name: string }[];
  unread: Record<string, number>;
  selected?: string;
  onOpen: (id: string) => void;
};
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
  const id = useId();
  return (
    <MobileTabs
      id={id}
      label={localize("会话状态", "Conversation status")}
      tabs={
        [
          { value: "all", label: localize("全部", "All") },
          { value: "active", label: localize("进行中", "In progress") },
          { value: "archived", label: localize("已归档", "Archived") },
        ] as const
      }
      value={value}
      onChange={onChange}
    />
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
  teamChats,
  search = "",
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
  teamChats?: TeamConversations;
  search?: string;
}) {
  const { nav } = useMobileTheme();
  const styles = useMobileStyles();
  const listId = useId();
  const query = search.trim().toLocaleLowerCase();
  const rooms = teamChats?.rooms.filter((room) => room.name.toLocaleLowerCase().includes(query));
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
    <View testID="mobile-session-list">
      {!!rooms?.length && teamChats && (
        <TeamConversationSection
          key={teamChats.deviceId}
          {...teamChats}
          rooms={rooms}
          searching={!!query}
        />
      )}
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
      {!all.length && !rooms?.length && <Text style={styles.empty}>{empty}</Text>}
    </View>
  );
}

function TeamConversationSection({
  rooms,
  unread,
  selected,
  onOpen,
  searching,
}: TeamConversations & { searching: boolean }) {
  const { colors, nav } = useMobileTheme();
  const styles = useMobileStyles();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const title = localize("团队群聊", "Team chats");
  const total = rooms.reduce((sum, room) => sum + (unread[room.id] ?? 0), 0);
  const badge = (count: number) =>
    count > 0 && (
      <Text
        aria-hidden
        style={[styles.sessionUnread, { color: colors.surface, backgroundColor: colors.danger }]}
      >
        {count > 99 ? "99+" : count}
      </Text>
    );
  const unreadLabel = (count: number) =>
    count > 0 ? localize("{1} 条未读", "{1} unread", count) : undefined;
  return (
    <View>
      {searching ? (
        <View style={styles.sessionGroupHeading}>
          <Ionicons aria-hidden name="chatbubbles-outline" size={14} color={nav.secondary} />
          <Text accessibilityRole="header" style={styles.sessionGroup}>
            {title}
          </Text>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityHint={unreadLabel(total)}
          accessibilityState={{ expanded }}
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          onPress={() => setExpanded(!expanded)}
          style={[styles.sessionGroupHeading, { minHeight: 44, paddingVertical: 0 }]}
        >
          <Ionicons
            aria-hidden
            name={expanded ? "chevron-down" : "chevron-forward"}
            size={14}
            color={nav.secondary}
          />
          <Text style={[styles.sessionGroup, { flex: 1 }]}>{title}</Text>
          {badge(total)}
        </Pressable>
      )}
      {(expanded || searching) && (
        <View nativeID={id}>
          {rooms.map((room, index) => {
            const active = room.id === selected;
            return (
              <View
                key={room.id}
                style={[
                  styles.sessionRow,
                  index > 0 && styles.sessionRowDivider,
                  active && styles.sessionRowSelected,
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={localize(
                    "打开会话：{1}",
                    "Open conversation: {1}",
                    room.name,
                  )}
                  accessibilityHint={unreadLabel(unread[room.id] ?? 0)}
                  accessibilityState={{ selected: active }}
                  aria-selected={active}
                  onPress={() => onOpen(room.id)}
                  style={styles.sessionOpen}
                >
                  <Ionicons
                    aria-hidden
                    name="chatbubbles-outline"
                    size={16}
                    color={active ? nav.accent : nav.secondary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[styles.sessionName, active && { color: nav.accent }]}
                  >
                    {room.name}
                  </Text>
                  {badge(unread[room.id] ?? 0)}
                </Pressable>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}
