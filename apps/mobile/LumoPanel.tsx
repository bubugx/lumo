import React, { useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  lumoWorkNeedsAttention,
  lumoWorkState,
  lumoWorkStatus,
  type LumoWork,
} from "@lumo/protocol/lumo";
import type { ConnectionState } from "./connection";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { colors, navigationColors as nav } from "./mobile-theme";
import { lumoWorkActive } from "./lumo-state";
import { LumoSettingsForm } from "./LumoSettingsForm";

export type LumoMessagePanel = "discussion" | "execution";

export function LumoPanel({
  panel,
  onPanel,
  state,
  work,
  error,
  onRefresh,
  onOpenSession,
  onOpenTask,
  navigationFeedback,
  messageContent,
  messageKey,
  onBackToDiscussion,
}: {
  panel?: "work" | "settings" | LumoMessagePanel;
  onPanel: (value?: "work" | "settings") => void;
  state: ConnectionState;
  work: LumoWork[];
  error: string;
  onRefresh: () => void;
  onOpenSession: (id: string) => void;
  onOpenTask: (id: string) => void;
  navigationFeedback?: React.ReactNode;
  messageContent?: React.ReactNode;
  messageKey?: string;
  onBackToDiscussion?: () => void;
}) {
  const inset = useSafeAreaInsets();
  const [filter, setFilter] = useState<"all" | "active">("all");
  const connected = state.status === "connected" && state.authorization !== "revoked";
  const active = work.filter(lumoWorkActive);
  const shown = filter === "active" ? active : work;
  const showingMessages = panel === "discussion" || panel === "execution";
  const title =
    panel === "settings"
      ? "管家设置"
      : panel === "discussion"
        ? "相关对话"
        : panel === "execution"
          ? "执行详情"
          : "已安排的工作";
  return (
    <Modal
      visible={!!panel}
      transparent
      animationType="none"
      onRequestClose={onBackToDiscussion || (() => onPanel())}
    >
      <KeyboardAvoidingView
        behavior={
          Platform.OS === "ios" ? "padding" : Platform.OS === "android" ? "height" : undefined
        }
        style={s.overlay}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭管家面板"
          onPress={() => onPanel()}
          style={StyleSheet.absoluteFill}
        />
        <View
          accessibilityViewIsModal
          testID={showingMessages ? "mobile-lumo-message-panel" : undefined}
          style={[
            s.sheet,
            showingMessages && s.messageSheet,
            { paddingBottom: Math.max(inset.bottom, 16), paddingTop: 8, marginTop: inset.top + 12 },
          ]}
        >
          <View style={s.handle} />
          <View style={s.header}>
            {onBackToDiscussion && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="返回相关对话"
                onPress={onBackToDiscussion}
                style={s.icon}
              >
                <Ionicons name="chevron-back" size={19} color={nav.secondary} />
              </Pressable>
            )}
            <Text accessibilityRole="header" style={s.title}>
              {title}
            </Text>
            {panel === "work" && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="管家设置"
                onPress={() => onPanel("settings")}
                style={s.icon}
              >
                <Ionicons name="options-outline" size={20} color={nav.secondary} />
              </Pressable>
            )}
            {panel === "settings" && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="返回已安排的工作"
                onPress={() => onPanel("work")}
                style={s.icon}
              >
                <Ionicons name="list-outline" size={20} color={nav.secondary} />
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭管家面板"
              onPress={() => onPanel()}
              style={s.icon}
            >
              <Ionicons name="close" size={21} color={nav.secondary} />
            </Pressable>
          </View>
          {navigationFeedback}
          <ScrollView
            key={showingMessages ? messageKey : undefined}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[s.content, showingMessages && s.messageContent]}
          >
            {showingMessages ? (
              messageContent
            ) : panel === "settings" ? (
              <LumoSettingsForm key={state.activeDeviceId} state={state} />
            ) : (
              <>
                <View style={s.filters}>
                  {(["all", "active"] as const).map((value) => (
                    <Pressable
                      key={value}
                      accessibilityRole="button"
                      accessibilityState={{ selected: filter === value }}
                      onPress={() => setFilter(value)}
                      style={[s.filter, filter === value && s.filterActive]}
                    >
                      <Text style={[s.filterText, filter === value && { color: nav.accent }]}>
                        {value === "all" ? `全部 ${work.length}` : `进行中 ${active.length}`}
                      </Text>
                    </Pressable>
                  ))}
                  <View style={{ flex: 1 }} />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="刷新管家工作"
                    disabled={!connected}
                    onPress={onRefresh}
                    style={s.icon}
                  >
                    <Ionicons name="refresh-outline" size={19} color={nav.secondary} />
                  </Pressable>
                </View>
                {!connected && (
                  <Text accessibilityLiveRegion="polite" style={s.hint}>
                    电脑未连接，当前为上次同步的进度。
                  </Text>
                )}
                {!!error && (
                  <Text accessibilityRole="alert" style={s.error}>
                    进度同步失败：{error}，可点击刷新重试。
                  </Text>
                )}
                {shown.map((item) => (
                  <View key={item.id} style={s.card}>
                    <Pressable
                      accessibilityRole={item.status === "deleted" ? undefined : "button"}
                      accessibilityLabel={
                        item.status === "deleted"
                          ? item.title
                          : `${item.sessionId ? "查看执行" : "查看任务"}：${item.title}`
                      }
                      disabled={
                        !connected || item.status === "deleted" || (!item.sessionId && !item.taskId)
                      }
                      onPress={() =>
                        item.sessionId
                          ? onOpenSession(item.sessionId)
                          : item.taskId && onOpenTask(item.taskId)
                      }
                      style={s.work}
                    >
                      <View style={s.workHeading}>
                        <Ionicons
                          name={
                            item.kind === "task"
                              ? "checkbox-outline"
                              : item.teamId
                                ? "people-outline"
                                : "chatbubble-outline"
                          }
                          size={18}
                          color={nav.accent}
                        />
                        <Text style={s.workTitle}>{item.title}</Text>
                        {item.status !== "deleted" && (
                          <Ionicons name="chevron-forward" size={16} color={nav.secondary} />
                        )}
                      </View>
                      <Text style={s.meta}>
                        {[
                          item.kind === "task" ? "任务" : item.teamId ? "团队会话" : "会话",
                          state.snapshot.workspaces.find((w) => w.id === item.workspaceId)?.name,
                          state.snapshot.roles?.find((r) => r.id === item.roleId)?.name ||
                            state.snapshot.agents.find((a) => a.id === item.agentId)?.name ||
                            item.agentId,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                      {!!(item.notice || item.reason) && (
                        <Text numberOfLines={3} style={s.hint}>
                          {item.notice || item.reason}
                        </Text>
                      )}
                    </Pressable>
                    <View style={s.workFooter}>
                      <Text
                        style={[
                          s.status,
                          lumoWorkNeedsAttention(lumoWorkState(item)) && { color: colors.warning },
                        ]}
                      >
                        {lumoWorkStatus(lumoWorkState(item))}
                      </Text>
                      {item.taskId ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`管理任务：${item.title}`}
                          disabled={!connected}
                          onPress={() => onOpenTask(item.taskId!)}
                          style={s.taskButton}
                        >
                          <Text style={s.taskButtonText}>管理任务</Text>
                          <Ionicons name="arrow-forward" size={14} color={nav.accent} />
                        </Pressable>
                      ) : (
                        item.status === "approval" && (
                          <Text style={s.hint}>进入执行会话处理授权</Text>
                        )
                      )}
                    </View>
                  </View>
                ))}
                {!shown.length && (
                  <View style={s.empty}>
                    <Ionicons name="sparkles-outline" size={30} color={nav.accent} />
                    <Text style={s.emptyTitle}>
                      {filter === "active" ? "当前没有进行中的工作" : "工作安排会显示在这里"}
                    </Text>
                    <Text style={s.hint}>
                      {filter === "active"
                        ? "可切换“全部”查看已完成的工作。"
                        : "把目标告诉管家，项目实施会安排到对应的任务和执行会话。"}
                    </Text>
                  </View>
                )}
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(32,29,38,0.28)" },
  sheet: {
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
    maxHeight: "94%",
    flexShrink: 1,
    backgroundColor: colors.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  messageSheet: { height: "90%" },
  handle: {
    width: 32,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    alignSelf: "center",
    marginBottom: 3,
  },
  header: { paddingHorizontal: 18, flexDirection: "row", alignItems: "center", gap: 2 },
  title: { flex: 1, color: colors.text, fontSize: 18, fontWeight: "600" },
  icon: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  content: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 16, gap: 14 },
  messageContent: { paddingHorizontal: 14 },
  filters: { flexDirection: "row", alignItems: "center", gap: 8 },
  filter: { minHeight: 44, paddingHorizontal: 13, borderRadius: 12, justifyContent: "center" },
  filterActive: { backgroundColor: nav.selected },
  filterText: { fontSize: 14, color: nav.secondary, fontWeight: "500" },
  card: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, borderRadius: 14 },
  work: { padding: 14, gap: 9 },
  workHeading: { flexDirection: "row", alignItems: "flex-start", gap: 9 },
  workTitle: { flex: 1, fontSize: 15, fontWeight: "600", lineHeight: 23, color: colors.text },
  meta: { fontSize: 12, lineHeight: 20, color: nav.secondary },
  hint: { fontSize: 13, lineHeight: 21, color: nav.secondary },
  error: { fontSize: 13, lineHeight: 21, color: colors.danger },
  workFooter: {
    minHeight: 48,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    marginHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    justifyContent: "space-between",
  },
  status: { fontSize: 13, color: nav.accent, fontWeight: "500" },
  taskButton: { minHeight: 44, flexDirection: "row", gap: 6, alignItems: "center" },
  taskButtonText: { color: nav.accent, fontSize: 13 },
  empty: { paddingVertical: 36, gap: 12, alignItems: "center" },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: "500" },
});
