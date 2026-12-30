import { NavigationModal } from "./NavigationModal";
import { localize } from "./mobile-copy";
import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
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
import { compactControl } from "./mobile-control-size";
import Ionicons from "./MobileIcon";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";
import { lumoWorkActive } from "./lumo-state";
import { LumoSettingsForm } from "./LumoSettingsForm";

export type LumoMessagePanel = "discussion" | "execution";

export function LumoPanel({
  panel,
  onPanel,
  reduceMotion,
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
  reduceMotion: boolean;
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
  const { nav, colors } = useMobileTheme();
  const s = useStyles();
  const inset = useSafeAreaInsets();
  const [filter, setFilter] = useState<"all" | "active">("all");
  const translateY = useRef(new Animated.Value(0)).current;
  const sheetHeight = useRef(0);
  const closing = useRef(false);
  const direction = useRef<"pending" | "down" | "ignored">("ignored");
  const gestureOptions = useRef({ onPanel, reduceMotion });
  gestureOptions.current = { onPanel, reduceMotion };

  useLayoutEffect(() => {
    closing.current = false;
    translateY.setValue(0);
    return () => {
      direction.current = "ignored";
      translateY.stopAnimation();
    };
  }, [panel, messageKey, translateY]);

  const drag = useMemo(() => {
    const settle = (dismiss: boolean, distance = 0) => {
      closing.current = dismiss;
      Animated.timing(translateY, {
        toValue: dismiss ? Math.max(sheetHeight.current, distance) : 0,
        duration: gestureOptions.current.reduceMotion ? 0 : dismiss ? 180 : 160,
        useNativeDriver: Platform.OS !== "web",
      }).start(({ finished }) => {
        if (finished && dismiss) gestureOptions.current.onPanel();
      });
    };
    const cancel = () => {
      if (direction.current === "down") settle(false);
      direction.current = "ignored";
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: (event) =>
        !closing.current && event.nativeEvent.touches.length === 1,
      onPanResponderGrant: () => {
        direction.current = "pending";
        translateY.setValue(0);
      },
      onPanResponderStart: (_, gesture) => {
        if (gesture.numberActiveTouches > 1) cancel();
      },
      onPanResponderMove: (_, { dx, dy, numberActiveTouches }) => {
        if (numberActiveTouches !== 1) {
          cancel();
          return;
        }
        if (direction.current === "pending" && Math.max(Math.abs(dx), Math.abs(dy)) >= 8) {
          direction.current = dy > Math.abs(dx) ? "down" : "ignored";
        }
        if (direction.current === "down") translateY.setValue(Math.max(0, dy));
      },
      onPanResponderRelease: (_, { dy }) => {
        if (direction.current === "down") settle(dy >= 96, dy);
        direction.current = "ignored";
      },
      onPanResponderTerminate: cancel,
    });
  }, [translateY]);

  const connected = state.status === "connected" && state.authorization !== "revoked";
  const active = work.filter(lumoWorkActive);
  const shown = filter === "active" ? active : work;
  const showingMessages = panel === "discussion" || panel === "execution";
  const title =
    panel === "settings"
      ? localize("管家设置", "Assistant settings")
      : panel === "discussion"
        ? localize("相关对话", "Related conversations")
        : panel === "execution"
          ? localize("执行详情", "Execution details")
          : localize("已安排的工作", "Scheduled work");
  return (
    <NavigationModal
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
          accessibilityLabel={localize("关闭管家面板", "Close Assistant panel")}
          onPress={() => onPanel()}
          style={StyleSheet.absoluteFill}
        />
        <Animated.View
          accessibilityViewIsModal
          testID={showingMessages ? "mobile-lumo-message-panel" : undefined}
          onLayout={(event) => {
            sheetHeight.current = event.nativeEvent.layout.height;
          }}
          style={[
            s.sheet,
            showingMessages && s.messageSheet,
            {
              paddingBottom: Math.max(inset.bottom, 16),
              marginTop: inset.top + 12,
              transform: [{ translateY }],
            },
          ]}
        >
          <View testID="mobile-lumo-sheet-handle" style={s.handleArea} {...drag.panHandlers}>
            <View pointerEvents="none" style={s.handle} />
          </View>
          <View style={s.header}>
            {onBackToDiscussion && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={localize("返回相关对话", "Back to related conversations")}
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
                accessibilityLabel={localize("管家设置", "Assistant settings")}
                onPress={() => onPanel("settings")}
                style={s.icon}
              >
                <Ionicons name="options-outline" size={20} color={nav.secondary} />
              </Pressable>
            )}
            {panel === "settings" && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={localize("返回已安排的工作", "Back to scheduled work")}
                onPress={() => onPanel("work")}
                style={s.icon}
              >
                <Ionicons name="list-outline" size={20} color={nav.secondary} />
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("关闭管家面板", "Close Assistant panel")}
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
                      style={s.filterTarget}
                    >
                      <View style={[s.filter, filter === value && s.filterActive]}>
                        <Text style={[s.filterText, filter === value && { color: nav.accent }]}>
                          {value === "all"
                            ? localize("全部 {1}", "All {1}", work.length)
                            : localize("进行中 {1}", "In progress {1}", active.length)}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                  <View style={{ flex: 1 }} />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={localize("刷新管家工作", "Refresh Assistant work")}
                    disabled={!connected}
                    onPress={onRefresh}
                    style={s.icon}
                  >
                    <Ionicons name="refresh-outline" size={19} color={nav.secondary} />
                  </Pressable>
                </View>
                {!connected && (
                  <Text accessibilityLiveRegion="polite" style={s.hint}>
                    {localize(
                      "电脑未连接，当前为上次同步的进度。",
                      "Computer disconnected. Showing last synced progress.",
                    )}
                  </Text>
                )}
                {!!error && (
                  <Text accessibilityRole="alert" style={s.error}>
                    {localize(
                      "进度同步失败：{1}，可点击刷新重试。",
                      "Could not sync progress: {1}. Refresh to try again.",
                      error,
                    )}
                  </Text>
                )}
                {shown.map((item) => (
                  <View key={item.id} style={s.card}>
                    <Pressable
                      accessibilityRole={item.status === "deleted" ? undefined : "button"}
                      accessibilityLabel={
                        item.status === "deleted"
                          ? item.title
                          : `${item.sessionId ? localize("查看执行", "View execution") : localize("查看任务", "View task")}：${item.title}`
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
                          item.kind === "task"
                            ? localize("任务", "Tasks")
                            : item.teamId
                              ? localize("团队会话", "Team conversation")
                              : localize("会话", "Conversations"),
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
                        {lumoWorkStatus(lumoWorkState(item), localize)}
                      </Text>
                      {item.taskId ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={localize(
                            "管理任务：{1}",
                            "Manage task: {1}",
                            item.title,
                          )}
                          disabled={!connected}
                          onPress={() => onOpenTask(item.taskId!)}
                          style={s.taskButton}
                        >
                          <Text style={s.taskButtonText}>
                            {localize("管理任务", "Manage task")}
                          </Text>
                          <Ionicons name="arrow-forward" size={14} color={nav.accent} />
                        </Pressable>
                      ) : (
                        item.status === "approval" && (
                          <Text style={s.hint}>
                            {localize(
                              "进入执行会话处理授权",
                              "Open the execution conversation to respond to the approval request",
                            )}
                          </Text>
                        )
                      )}
                    </View>
                  </View>
                ))}
                {!shown.length && (
                  <View style={s.empty}>
                    <Ionicons name="sparkles-outline" size={30} color={nav.accent} />
                    <Text style={s.emptyTitle}>
                      {filter === "active"
                        ? localize("当前没有进行中的工作", "No work in progress")
                        : localize("工作安排会显示在这里", "Scheduled work will appear here")}
                    </Text>
                    <Text style={s.hint}>
                      {filter === "active"
                        ? localize(
                            "可切换“全部”查看已完成的工作。",
                            "Switch to “All” to see completed work.",
                          )
                        : localize(
                            "把目标告诉管家，项目实施会安排到对应的任务和执行会话。",
                            "Tell the Assistant your goal. Project work will be organized into tasks and execution conversations.",
                          )}
                    </Text>
                  </View>
                )}
              </>
            )}
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </NavigationModal>
  );
}

const useStyles = createThemedStyles(({ colors, nav }) => ({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    overflow: "hidden",
    backgroundColor: colors.softScrim,
  },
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
  handleArea: {
    flexShrink: 0,
    height: 28,
    paddingTop: 8,
    alignItems: "center",
    ...(Platform.OS === "web" ? ({ touchAction: "none" } as ViewStyle) : {}),
  },
  handle: {
    width: 32,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
  },
  header: { paddingHorizontal: 18, flexDirection: "row", alignItems: "center", gap: 2 },
  title: { flex: 1, color: colors.text, fontSize: 18, fontWeight: "600" },
  icon: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  content: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 16, gap: 14 },
  messageContent: { paddingHorizontal: 14 },
  filters: { flexDirection: "row", alignItems: "center", gap: 8 },
  filterTarget: { minHeight: compactControl.targetSize, justifyContent: "center" },
  filter: compactControl.face,
  filterActive: { backgroundColor: nav.selected },
  filterText: { ...compactControl.label, color: nav.secondary, fontWeight: "500" },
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
}));
