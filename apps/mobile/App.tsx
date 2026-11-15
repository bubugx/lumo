import { projectGroups } from "@lumo/protocol/project-groups";
import { Glass, Action, Pressable } from "./MobileControls";
import { ApprovalRemote } from "./ApprovalRemote";
import { TaskQueue } from "./TaskQueue";
import { TeamTasks } from "./TeamTasks";
import { colors, warn } from "./mobile-theme";
import { styles } from "./mobile-styles";
import { DevicePage } from "./DevicePage";
import { deviceCoordinator } from "./device-coordination";
import { useUsageMetrics } from "./usage";
import * as Clipboard from "expo-clipboard";
import { useAndroidUpdate } from "./client-updates";
import { useMobileNavigation } from "./navigation";
import React, { useEffect, useState, useRef } from "react";
import {
  View,
  Text,
  TextInput,
  ScrollView,
  StyleSheet,
  Platform,
  ActivityIndicator,
  Animated,
  AccessibilityInfo,
  Modal,
  Alert,
  KeyboardAvoidingView,
  AppState,
  useWindowDimensions,
} from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import Ionicons from "./MobileIcon";
import { StatusBar } from "expo-status-bar";
import PairingScanner from "./PairingScanner";
import { parsePairingLink, sessionModeLocked } from "@lumo/protocol";
import * as Linking from "expo-linking";
import {
  connection,
  type MobileSession,
  type MobileAttachment,
} from "./connection";
import { pickAttachments } from "./attachments";
import { MessageContent } from "./MessageContent";
import { MessageImage } from "./MessageImage";
const statusLabel = (s: string) =>
  ({
    thinking: "执行中",
    approval: "待审批",
    completed: "已完成",
    error: "需关注",
    cancelled: "已暂停",
    idle: "就绪",
  })[s] || s;
function Mobile() {
  const appUpdate = useAndroidUpdate();
  const inset = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const appWidth = Math.min(width, 720);
  const wide = appWidth >= 600;
  const pagePadding = wide ? 20 : Math.max(12, inset.left, inset.right);
  const moreAnchor = useRef<View>(null);
  const [morePosition, setMorePosition] = useState<{
    top: number;
    right: number;
  } | null>(null);
  const measureMore = () =>
    moreAnchor.current?.measureInWindow((x, y, w, h) =>
      setMorePosition({ top: y + h + 4, right: Math.max(12, width - x - w) }),
    );
  const [picker, setPickerState] = useState<
    | "agent"
    | "account"
    | "workspace"
    | "mode"
    | "members"
    | "manage"
    | "sessions"
    | "projects"
    | "device"
    | "more"
    | null
  >(null);
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion);
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduceMotion,
    );
    return () => subscription.remove();
  }, []);
  const lastPicker = useRef(picker);
  if (picker !== null) lastPicker.current = picker;
  const presentedPicker = picker ?? lastPicker.current;
  const drawerProgress = useRef(new Animated.Value(0)).current;
  const setPicker = (next: typeof picker) => {
    drawerProgress.stopAnimation();
    if (picker === "sessions" && next === null) {
      Animated.timing(drawerProgress, {
        toValue: 0,
        duration: reduceMotion ? 0 : 180,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setPickerState(null);
      });
    } else setPickerState(next);
  };
  useEffect(() => {
    if (picker !== "sessions") return;
    drawerProgress.setValue(0);
    Animated.timing(drawerProgress, {
      toValue: 1,
      duration: reduceMotion ? 0 : 220,
      useNativeDriver: true,
    }).start();
    return () => drawerProgress.stopAnimation();
  }, [picker, drawerProgress]);
  const messageScroll = useRef<ScrollView>(null);
  const followMessages = useRef(true);
  const scrollPosition = useRef({ y: 0, height: 0 });
  const historyAnchor = useRef<{ y: number; height: number } | null>(null);
  const [showLatest, setShowLatest] = useState(false);

  const [state, setState] = useState(connection.state);
  const { tab, setTab, sessionId, setSessionId, back } = useMobileNavigation();
  const utilityPage = tab === "device" || tab === "settings";
  const openPage = (page: "device" | "settings") => {
    setPicker(null);
    setTab(page);
  };
  useEffect(() => {
    if (picker !== "more") return;
    const frame = requestAnimationFrame(measureMore);
    return () => cancelAnimationFrame(frame);
  }, [picker, width, height]);
  useEffect(() => {
    followMessages.current = true;
    historyAnchor.current = null;
    scrollPosition.current = { y: 0, height: 0 };
    setShowLatest(false);
  }, [sessionId, state.activeDeviceId]);
  const [scanning, setScanning] = useState(false);
  const incomingLink = useRef<string | null>(null);
  const usage = useUsageMetrics();
  const [draft, setDraft] = useState("");
  const [sourceMessageId, setSourceMessageId] = useState("");
  const requestInFlight = useRef(false);
  const composerInput = useRef<TextInput>(null);
  const [agent, setAgent] = useState("");
  const [providerInstanceId, setProviderInstanceId] = useState("");
  const [workspace, setWorkspace] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<"all" | "active" | "archived">("all");
  const [mode, setMode] = useState<"single" | "team">("single");
  const [members, setMembers] = useState<string[] | undefined>();
  const [memberDraft, setMemberDraft] = useState<string[]>([]);
  const [files, setFiles] = useState<MobileAttachment[]>([]);
  const [uploading, setUploading] = useState("");
  const [manageId, setManageId] = useState("");
  const [rename, setRename] = useState("");
  const [editingDevice, setEditingDevice] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const previousDevice = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      previousDevice.current &&
      previousDevice.current !== state.activeDeviceId
    ) {
      setSessionId("");
      setDraft("");
      setFiles([]);
      setSourceMessageId("");
      setAgent("");
      setProviderInstanceId("");
      setWorkspace("");
      setMembers(undefined);
      setMode("single");
      setManageId("");
      setDirectory(undefined);
      setSearch("");
      setPicker(null);
    }
    previousDevice.current = state.activeDeviceId;
  }, [state.activeDeviceId]);
  const [search, setSearch] = useState("");
  const [directory, setDirectory] = useState<{
    path: string;
    parent: string | null;
    name: string;
    entries: { path: string; name: string; kind?: "file" | "directory" }[];
  }>();
  const [directoryBusy, setDirectoryBusy] = useState(false);
  const browseProjects = async (path = "") => {
    if (!state.snapshot.capabilities?.includes("project_browser")) {
      warn("请先将电脑端更新到最新版本。");
      return;
    }
    setPicker("projects");
    setDirectoryBusy(true);
    try {
      setDirectory(await connection.request("browse_projects", { path }));
    } catch (error) {
      warn((error as Error).message);
    } finally {
      setDirectoryBusy(false);
    }
  };
  const selectProject = async (path = directory?.path) => {
    if (!path) return;
    setDirectoryBusy(true);
    try {
      const result = await connection.request<{
        workspace: { id: string };
        snapshot: typeof state.snapshot;
      }>("select_project", { path });
      connection.update({ snapshot: result.snapshot });
      setWorkspace(result.workspace.id);
      setPicker(null);
    } catch (error) {
      warn((error as Error).message);
    } finally {
      setDirectoryBusy(false);
    }
  };
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const connectCode = (value: string) => {
    setScanning(false);
    openPage("device");
    try {
      parsePairingLink(value);
    } catch {
      warn("请扫描电脑端 Lumo 生成的连接二维码。");
      return;
    }
    if (incomingLink.current === value) return;
    incomingLink.current = value;
    setBusy(true);
    void connection
      .connect(value)
      .catch((error: Error) => {
        incomingLink.current = null;
        warn(error.message);
      })
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    const dispose = connection.subscribe(setState);
    void connection
      .restore()
      .then(() => deviceCoordinator.restore().catch(() => {}))
      .then(() => Linking.getInitialURL())
      .then((url) => {
        if (url?.startsWith("lumo://pair")) {
          connectCode(url);
        }
      })
      .catch(() => {});
    const event = Linking.addEventListener("url", ({ url }) => {
      if (url.startsWith("lumo://pair")) {
        connectCode(url);
      }
    });
    const active = AppState.addEventListener("change", (s) =>
      connection.setActive(s === "active"),
    );
    const online = () => connection.setActive(true);
    const visibility = () =>
      connection.setActive(document.visibilityState === "visible");
    if (Platform.OS === "web") {
      window.addEventListener("online", online);
      document.addEventListener("visibilitychange", visibility);
    }
    return () => {
      dispose();
      event.remove();
      active.remove();
      if (Platform.OS === "web") {
        window.removeEventListener("online", online);
        document.removeEventListener("visibilitychange", visibility);
      }
    };
  }, []);
  const [historyBusy, setHistoryBusy] = useState(false);
  const current = state.snapshot.sessions.find((s) => s.id === sessionId);
  const groupSessions = (sessions: MobileSession[]) => {
    const { groups, unassigned } = projectGroups(
      state.snapshot.workspaces,
      sessions,
      (s) => !!s.busy || ["thinking", "approval"].includes(s.status),
      (s) => s.messages.at(-1)?.time || s.created,
    );
    return [
      ...groups.filter((g) => g.sessions.length),
      ...(unassigned.length
        ? [{ workspace: { id: "", name: "未关联项目" }, sessions: unassigned }]
        : []),
    ];
  };
  const historyInFlight = useRef<string | null>(null);
  const loadHistory = (preservePosition = true) => {
    const latest = connection.state.snapshot.sessions.find(
      (s) => s.id === sessionId,
    );
    if (
      historyInFlight.current === `${state.activeDeviceId}:${sessionId}` ||
      !latest?.messages.length ||
      (latest.messageTotal || 0) <= latest.messages.length
    )
      return;
    const deviceId = state.activeDeviceId,
      id = latest.id,
      before = latest.messages[0].id;
    if (preservePosition) {
      followMessages.current = false;
      historyAnchor.current = { ...scrollPosition.current };
    }
    const requestKey = `${deviceId}:${id}`;
    historyInFlight.current = requestKey;
    setHistoryBusy(true);
    void connection
      .request<MobileSession>("message_history", { sessionId: id, before })
      .then((page) => {
        if (connection.state.activeDeviceId !== deviceId || !page) return;
        if (!page.messages.length)
          throw new Error("历史消息读取失败，请重试或刷新会话");
        const snapshot = connection.state.snapshot;
        connection.update({
          snapshot: {
            ...snapshot,
            sessions: snapshot.sessions.map((s) =>
              s.id === id
                ? {
                    ...s,
                    messages: [
                      ...page.messages,
                      ...s.messages.filter(
                        (m) => !page.messages.some((old) => old.id === m.id),
                      ),
                    ],
                  }
                : s,
            ),
          },
        });
      })
      .catch((e) => {
        historyAnchor.current = null;
        warn(e.message);
      })
      .finally(() => {
        if (historyInFlight.current === requestKey) {
          historyInFlight.current = null;
          setHistoryBusy(false);
        }
      });
  };
  useEffect(() => {
    if (
      current &&
      current.messages.length < 25 &&
      (current.messageTotal || 0) > current.messages.length
    )
      loadHistory(false);
  }, [
    current?.id,
    current?.messages.length,
    current?.messageTotal,
    state.activeDeviceId,
  ]);

  const selectedMode = current?.mode || mode;
  const selectedMembers =
    current?.roleIds ||
    members ||
    state.snapshot.roles?.map((role) => role.id) ||
    [];
  const managed = state.snapshot.sessions.find((s) => s.id === manageId);
  const connected = state.status === "connected";
  const agentId = current?.agentId || agent || state.snapshot.agents[0]?.id;
  const workspaceId = current?.workspaceId || workspace;
  const run = async (fn: () => Promise<unknown>) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      warn((e as Error).message);
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  };
  const clearFiles = () => {
    for (const file of files)
      void connection
        .request("upload_remove", { uploadId: file.id })
        .catch(() => {});
    setFiles([]);
    setSourceMessageId("");
  };
  const requireFeature = (feature: string) => {
    if (!state.snapshot.capabilities?.includes(feature)) {
      warn("请先更新电脑端 Lumo，再使用此功能。");
      return false;
    }
    return true;
  };
  const configure = async (
    nextMode: "single" | "team",
    nextMembers = selectedMembers,
  ) => {
    if (current) {
      if (nextMode !== current.mode && sessionModeLocked(current)) {
        warn("会话开始后不能切换模式，请新建会话");
        return;
      }
      if (!requireFeature("session_mode")) return;
      await run(async () => {
        const snapshot = await connection.request("configure_session", {
          sessionId: current.id,
          mode: nextMode,
          roleIds: nextMembers,
        });
        connection.update({ snapshot });
        setPicker(null);
      });
    } else {
      setMode(nextMode);
      setMembers(nextMembers);
      setPicker(null);
    }
  };
  const manage = (session: MobileSession) => {
    setManageId(session.id);
    setRename(session.name);
    setPicker("manage");
  };
  const manageAction = (action: string) =>
    void run(async () => {
      if (!managed || !requireFeature("session_management")) return;
      const snapshot = await connection.request("manage_session", {
        sessionId: managed.id,
        ...(action === "rename" ? { name: rename } : { action }),
      });
      connection.update({ snapshot });
      setPicker(null);
      if (["archive", "delete"].includes(action) && sessionId === managed.id) {
        clearFiles();
        setSessionId("");
        setTab("new");
      }
    });
  const deleteManaged = () => {
    if (Platform.OS === "web") {
      if (window.confirm("删除这段会话？此操作无法撤销。"))
        manageAction("delete");
    } else
      Alert.alert("删除会话", "此操作无法撤销。", [
        { text: "取消", style: "cancel" },
        {
          text: "删除",
          style: "destructive",
          onPress: () => manageAction("delete"),
        },
      ]);
  };
  const attach = () =>
    void run(async () => {
      if (!requireFeature("attachments")) return;
      const target = sessionId;
      try {
        await pickAttachments(
          files,
          (file) => {
            if (sessionRef.current === target)
              setFiles((previous) => [...previous, file]);
            else
              void connection
                .request("upload_remove", { uploadId: file.id })
                .catch(() => {});
          },
          setUploading,
        );
      } finally {
        setUploading("");
      }
    });
  const open = (session: MobileSession) => {
    if (busy) return;
    clearFiles();
    followMessages.current = true;
    setSessionId(session.id);
    setDraft("");
    void connection
      .request("snapshot", { sessionId: session.id })
      .then((snapshot) => connection.update({ snapshot }))
      .catch((e) => warn(e.message));
  };
  const submit = () =>
    void run(async () => {
      if (!draft.trim() && !files.length) return;
      let id = sessionId;
      if (!id) {
        const result = await connection.request<{ id: string }>("new_session", {
          agentId: agent || state.snapshot.agents[0]?.id,
          providerInstanceId: providerInstanceId || undefined,
          workspaceId: workspace,
          mode,
          roleIds: members,
        });
        id = result.id;
        setSessionId(id);
      }
      followMessages.current = true;
      await connection.request("send_message", {
        sessionId: id,
        text: draft,
        sourceMessageId: sourceMessageId || undefined,
        attachmentIds: files.map((file) => file.id),
      });
      clearFiles();
      setDraft("");
      setTab("new");
    });
  const copyMessage = (sessionId: string, messageId: string) => {
    // Safari requires clipboard.write during the gesture, before network awaits.
    const original = connection.request<{ text: string }>("get_message", {
      sessionId,
      messageId,
    });
    if (
      Platform.OS === "web" &&
      typeof ClipboardItem !== "undefined" &&
      navigator.clipboard?.write
    ) {
      const content = original.then(
        ({ text }) => new Blob([text], { type: "text/plain" }),
      );
      void navigator.clipboard
        .write([new ClipboardItem({ "text/plain": content })])
        .catch((e) => warn(e.message));
    } else {
      void original
        .then(({ text }) => Clipboard.setStringAsync(text))
        .catch((e) => warn(e.message));
    }
  };
  const messageAction = (
    message: MobileSession["messages"][number],
    retry: boolean,
  ) =>
    void run(async () => {
      if (!current || current.busy || current.archivedAt || !connected) return;
      if (!retry && (draft.trim() || files.length)) {
        const replace =
          Platform.OS === "web"
            ? window.confirm("用这条消息替换当前草稿？")
            : await new Promise<boolean>((resolve) =>
                Alert.alert(
                  "替换草稿",
                  "用这条消息替换当前草稿？",
                  [
                    {
                      text: "取消",
                      onPress: () => resolve(false),
                      style: "cancel",
                    },
                    { text: "替换", onPress: () => resolve(true) },
                  ],
                  { cancelable: true, onDismiss: () => resolve(false) },
                ),
              );
        if (!replace) return;
      }
      const original = await connection.request<{
        text: string;
        attachments: MobileAttachment[];
      }>("get_message", { sessionId: current.id, messageId: message.id });
      if (retry) {
        await connection.request("send_message", {
          sessionId: current.id,
          sourceMessageId: message.id,
          retry: true,
          text: original.text,
          attachmentIds: original.attachments.map((f) => f.id),
        });
      } else {
        clearFiles();
        setDraft(original.text);
        setFiles(original.attachments);
        setSourceMessageId(message.id);
        composerInput.current?.focus();
      }
    });
  const connectionsContent = (
    <DevicePage
      state={state}
      connected={connected}
      busy={busy}
      uploading={!!uploading}
      appUpdate={appUpdate}
      onReconnect={() => void run(() => connection.connect())}
      onScan={() => {
        incomingLink.current = null;
        setScanning(true);
      }}
      onSelect={(device) => void run(() => connection.switchDevice(device.id))}
      onManage={(device) => {
        setEditingDevice(device.id);
        setDeviceName(device.name);
        setPicker("device");
      }}
      onOpenTask={(deviceId, id) =>
        void run(async () => {
          clearFiles();
          await connection.switchDevice(deviceId);
          await connection.viewSession(deviceId, id);
          followMessages.current = true;
          setSessionId(id);
          setTab("new");
          setDraft("");
          setPicker(null);
        })
      }
    />
  );
  const settingsContent = (
    <View style={{ gap: 12 }}>
      <Pressable
        accessibilityRole="switch"
        aria-checked={usage.enabled}
        accessibilityLabel="匿名使用统计"
        accessibilityState={{ checked: usage.enabled }}
        onPress={() => void usage.setEnabled(!usage.enabled)}
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          paddingVertical: 8,
          minHeight: 44,
          alignItems: "center",
        }}
      >
        <Text style={styles.smallMuted}>匿名使用统计</Text>
        <Text style={styles.smallMuted}>
          {usage.enabled ? "已开启" : "已关闭"}
        </Text>
      </Pressable>
      <Text style={styles.smallMuted}>
        仅发送启动、活跃和任务完成或失败计数，不包含聊天与文件内容。
      </Text>
    </View>
  );
  return (
    <View
      style={[
        styles.root,
        { width: "100%", maxWidth: 720, alignSelf: "center" },
      ]}
    >
      <StatusBar style="dark" />
      <View
        style={[
          styles.container,
          {
            paddingTop: inset.top + 4,
            paddingBottom: inset.bottom + 8,
            paddingHorizontal: pagePadding,
          },
        ]}
      >
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={utilityPage ? "返回" : "切换会话"}
            accessibilityState={{ expanded: picker === "sessions" }}
            style={styles.iconButton}
            onPress={() => (utilityPage ? back() : setPicker("sessions"))}
          >
            <Ionicons
              name={utilityPage ? "arrow-back" : "menu-outline"}
              size={22}
              color={colors.text}
            />
          </Pressable>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={styles.chatTitle}>
              {tab === "device"
                ? "连接管理"
                : tab === "settings"
                  ? "设置"
                  : current?.name || "Lumo"}
            </Text>
            {!utilityPage && (
              <Text numberOfLines={1} style={styles.chatSubtitle}>
                {connected
                  ? current
                    ? state.snapshot.workspaces.find(
                        (w) => w.id === current.workspaceId,
                      )?.name || "自由对话"
                    : "你的 AI 工作伙伴"
                  : state.status === "connecting"
                    ? "正在连接电脑…"
                    : "未连接电脑"}
              </Text>
            )}
          </View>
          {!utilityPage && (
            <View ref={moreAnchor} collapsable={false}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="更多"
                accessibilityState={{ expanded: picker === "more" }}
                style={styles.iconButton}
                onPress={() => {
                  measureMore();
                  setPicker("more");
                }}
              >
                <Ionicons
                  name="ellipsis-horizontal"
                  size={24}
                  color={colors.text}
                />
              </Pressable>
            </View>
          )}
        </View>
        {utilityPage ? (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={styles.utilityContent}
            keyboardShouldPersistTaps="handled"
          >
            {tab === "device" ? connectionsContent : settingsContent}
          </ScrollView>
        ) : (
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={styles.conversation}
          >
            <ScrollView
              ref={messageScroll}
              style={{ flex: 1 }}
              contentContainerStyle={[
                styles.messages,
                !current && styles.emptyChatScroll,
              ]}
              keyboardShouldPersistTaps="handled"
              maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
              scrollEventThrottle={100}
              onScroll={(event) => {
                const { layoutMeasurement, contentOffset, contentSize } =
                  event.nativeEvent;
                const previousY = scrollPosition.current.y;
                scrollPosition.current = {
                  y: contentOffset.y,
                  height: contentSize.height,
                };
                const atBottom =
                  contentSize.height -
                    contentOffset.y -
                    layoutMeasurement.height <
                  48;
                if (contentOffset.y < previousY - 2)
                  followMessages.current = false;
                else if (atBottom && !historyAnchor.current)
                  followMessages.current = true;
                setShowLatest(!atBottom);
                if (contentOffset.y < 80 && !followMessages.current)
                  loadHistory();
              }}
              onContentSizeChange={(_, nextHeight) => {
                const anchor = historyAnchor.current;
                if (anchor && nextHeight !== anchor.height) {
                  historyAnchor.current = null;
                  if (Platform.OS === "web")
                    messageScroll.current?.scrollTo({
                      y: anchor.y + nextHeight - anchor.height,
                      animated: false,
                    });
                } else if (followMessages.current) {
                  messageScroll.current?.scrollToEnd({ animated: false });
                }
                scrollPosition.current.height = nextHeight;
              }}
            >
              {current ? (
                <>
                  {!!current.messages.length &&
                    (current.messageTotal || 0) > current.messages.length && (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="加载更早的消息"
                        style={{
                          minHeight: 44,
                          justifyContent: "center",
                          alignItems: "center",
                        }}
                        disabled={historyBusy}
                        onPress={() => loadHistory()}
                      >
                        <Text style={styles.smallMuted}>
                          {historyBusy ? "正在加载历史消息…" : "加载更早的消息"}
                        </Text>
                      </Pressable>
                    )}
                  {current.messages.map((m) => (
                    <View
                      key={`${state.activeDeviceId}:${current.id}:${m.id}`}
                      style={[
                        styles.message,
                        m.role === "user" && { alignSelf: "flex-end" },
                      ]}
                    >
                      <View
                        style={
                          m.role === "user" &&
                          (m.text.trim() ||
                            m.blocks?.some(
                              (b) => b.type !== "text" || b.text.trim(),
                            ))
                            ? styles.userMessage
                            : undefined
                        }
                      >
                        {m.role !== "user" && (
                          <View style={styles.messageBy}>
                            <View style={styles.messageAvatar}>
                              <Ionicons
                                name="sparkles-outline"
                                size={16}
                                color={colors.accent}
                              />
                            </View>
                            <Text style={styles.messageName}>
                              {m.name || "Agent"}
                            </Text>
                          </View>
                        )}
                        <MessageContent
                          message={m}
                          sessionId={current.id}
                          fallback={statusLabel(m.status || current.status)}
                        />
                        {!!m.attachments?.length && (
                          <View style={{ gap: 6, marginTop: 8 }}>
                            {m.attachments.map((file) =>
                              file.mime.startsWith("image/") ? (
                                <MessageImage
                                  key={file.id}
                                  sessionId={current.id}
                                  messageId={m.id}
                                  reference={file.id}
                                  attachment
                                  name={file.name}
                                />
                              ) : (
                                <View
                                  key={file.id}
                                  style={styles.attachmentChip}
                                >
                                  <Ionicons
                                    name="document-outline"
                                    size={16}
                                    color={colors.accent}
                                  />
                                  <Text style={styles.smallMuted}>
                                    {file.name} · {Math.ceil(file.size / 1024)}{" "}
                                    KB
                                  </Text>
                                </View>
                              ),
                            )}
                          </View>
                        )}
                      </View>
                      {m.role === "user" && (
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "flex-end",
                            gap: 12,
                            marginTop: 8,
                          }}
                        >
                          <Text style={styles.smallMuted}>
                            {new Date(m.time).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                              hour12: false,
                            })}
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="复制消息"
                            hitSlop={8}
                            onPress={() => copyMessage(current.id, m.id)}
                          >
                            <Ionicons
                              name="copy-outline"
                              size={15}
                              color={colors.muted}
                            />
                          </Pressable>
                          {m.failed && (
                            <>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="编辑消息"
                                disabled={
                                  busy ||
                                  current.busy ||
                                  !!current.archivedAt ||
                                  !connected
                                }
                                onPress={() => messageAction(m, false)}
                              >
                                <Text
                                  style={[
                                    styles.smallMuted,
                                    (busy || current.busy || !connected) && {
                                      opacity: 0.4,
                                    },
                                  ]}
                                >
                                  编辑
                                </Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="重试消息"
                                disabled={
                                  busy ||
                                  current.busy ||
                                  !!current.archivedAt ||
                                  !connected
                                }
                                onPress={() => messageAction(m, true)}
                              >
                                <Text
                                  style={[
                                    styles.smallMuted,
                                    (busy || current.busy || !connected) && {
                                      opacity: 0.4,
                                    },
                                  ]}
                                >
                                  重试
                                </Text>
                              </Pressable>
                            </>
                          )}
                        </View>
                      )}
                      {m.approval && (
                        <ApprovalRemote sessionId={current.id} message={m} />
                      )}
                    </View>
                  ))}
                </>
              ) : (
                <View style={styles.emptyChat}>
                  <View style={styles.largeIcon}>
                    <Ionicons
                      name="sparkles-outline"
                      size={32}
                      color={colors.accent}
                    />
                  </View>
                  <Text style={styles.emptyChatTitle}>想一起完成什么？</Text>
                  <Text style={styles.emptyChatBody}>
                    {connected
                      ? "描述你的想法，电脑上的 Agent 会接着工作。"
                      : "连接电脑，同步项目和会话，随时继续工作。"}
                  </Text>
                  {!connected && (
                    <Action
                      secondary
                      title="连接电脑"
                      icon="link-outline"
                      onPress={() => openPage("device")}
                    />
                  )}
                </View>
              )}
            </ScrollView>
            {showLatest && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="回到最新消息"
                style={{
                  alignSelf: "center",
                  minHeight: 44,
                  justifyContent: "center",
                  paddingHorizontal: 16,
                  borderRadius: 22,
                  backgroundColor: colors.rail,
                }}
                onPress={() => {
                  followMessages.current = true;
                  historyAnchor.current = null;
                  setShowLatest(false);
                  messageScroll.current?.scrollToEnd({
                    animated: !reduceMotion,
                  });
                }}
              >
                <Text style={styles.smallMuted}>回到最新消息 ↓</Text>
              </Pressable>
            )}
            {current && ["thinking", "approval"].includes(current.status) && (
              <View style={styles.liveRow}>
                <ActivityIndicator size="small" color={colors.accent} />
                <Text style={styles.smallMuted}>
                  {current.status === "approval"
                    ? "等待你的确认"
                    : "Agent 正在执行"}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    void run(() =>
                      connection.request("stop_run", { sessionId: current.id }),
                    )
                  }
                  style={styles.stopButton}
                >
                  <Text style={styles.stopText}>停止</Text>
                </Pressable>
              </View>
            )}
            {state.snapshot.capabilities?.includes("host_team") && (
              <TeamTasks session={current} connected={connected} />
            )}
            {state.snapshot.capabilities?.includes("host_queue") && (
              <TaskQueue session={current} connected={connected} />
            )}
            {(connected || current) && (
              <Glass style={styles.chatComposer}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  contentContainerStyle={styles.composerContext}
                  style={{ flexGrow: 0 }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="会话模式"
                    style={styles.contextButton}
                    disabled={
                      busy ||
                      current?.busy ||
                      !!current?.archivedAt ||
                      sessionModeLocked(current)
                    }
                    onPress={() => setPicker("mode")}
                  >
                    <Ionicons
                      name={
                        selectedMode === "team"
                          ? "people-outline"
                          : "terminal-outline"
                      }
                      size={16}
                      color={colors.accent}
                    />
                    <Text style={styles.contextText}>
                      {selectedMode === "team" ? "群聊" : "任务"}
                    </Text>
                    <Ionicons
                      name="chevron-down"
                      size={12}
                      color={colors.muted}
                    />
                  </Pressable>
                  {selectedMode === "team" && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="群聊成员"
                      style={styles.contextButton}
                      disabled={busy || current?.busy}
                      onPress={() => {
                        setMemberDraft(selectedMembers);
                        setPicker("members");
                      }}
                    >
                      <Text style={styles.contextText}>
                        成员 · {selectedMembers.length}
                      </Text>
                      <Ionicons
                        name="chevron-down"
                        size={12}
                        color={colors.muted}
                      />
                    </Pressable>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="选择 Agent"
                    disabled={!!current}
                    onPress={() => setPicker("agent")}
                    style={styles.contextButton}
                  >
                    <Ionicons
                      name="terminal-outline"
                      size={15}
                      color={colors.accent}
                    />
                    <Text numberOfLines={1} style={styles.contextText}>
                      {state.snapshot.agents.find((a) => a.id === agentId)
                        ?.name || "选择 Agent"}
                    </Text>
                    {!current && (
                      <Ionicons
                        name="chevron-down"
                        size={12}
                        color={colors.muted}
                      />
                    )}
                  </Pressable>
                  {(state.snapshot.providerInstances?.some(
                    (item) => item.agentId === agentId,
                  ) ||
                    current?.providerInstanceId) && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="选择账号实例"
                      disabled={!!current}
                      onPress={() => setPicker("account")}
                      style={styles.contextButton}
                    >
                      <Text numberOfLines={1} style={styles.contextText}>
                        {state.snapshot.providerInstances?.find(
                          (item) =>
                            item.id ===
                            (current?.providerInstanceId || providerInstanceId),
                        )?.name ||
                          (current?.providerInstanceId
                            ? "账号已移除"
                            : "默认账号")}
                      </Text>
                      {!current && (
                        <Ionicons
                          name="chevron-down"
                          size={12}
                          color={colors.muted}
                        />
                      )}
                    </Pressable>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="选择项目"
                    disabled={!!current}
                    onPress={() => setPicker("workspace")}
                    style={styles.contextButton}
                  >
                    <Ionicons
                      name="folder-outline"
                      size={15}
                      color={colors.muted}
                    />
                    <Text numberOfLines={1} style={styles.contextText}>
                      {state.snapshot.workspaces.find(
                        (w) => w.id === workspaceId,
                      )?.name || "无项目"}
                    </Text>
                    {!current && (
                      <Ionicons
                        name="chevron-down"
                        size={12}
                        color={colors.muted}
                      />
                    )}
                  </Pressable>
                </ScrollView>
                {!!files.length && (
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      gap: 8,
                      padding: 8,
                    }}
                  >
                    {files.map((file) => (
                      <Pressable
                        key={file.id}
                        accessibilityRole="button"
                        accessibilityLabel={"移除附件：" + file.name}
                        disabled={busy}
                        onPress={() => {
                          setFiles((previous) =>
                            previous.filter((item) => item.id !== file.id),
                          );
                          void connection
                            .request("upload_remove", { uploadId: file.id })
                            .catch(() => {});
                        }}
                        style={styles.attachmentChip}
                      >
                        <Ionicons
                          name="document-outline"
                          size={16}
                          color={colors.accent}
                        />
                        <Text numberOfLines={1} style={{ maxWidth: 180 }}>
                          {file.name}
                        </Text>
                        <Ionicons name="close" size={14} color={colors.muted} />
                      </Pressable>
                    ))}
                  </View>
                )}
                {!!uploading && (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={styles.smallMuted}
                  >
                    {uploading}
                  </Text>
                )}
                <View style={styles.composerLine}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="添加文件或图片"
                    style={styles.iconButton}
                    disabled={busy || !connected || !!current?.archivedAt}
                    onPress={attach}
                  >
                    <Ionicons
                      name="attach-outline"
                      size={23}
                      color={colors.accent}
                    />
                  </Pressable>
                  <TextInput
                    ref={composerInput}
                    value={draft}
                    onChangeText={setDraft}
                    placeholder={
                      current?.execution?.kind === "goal" &&
                      current.execution.status === "active"
                        ? "补充要求，直接引导当前目标…"
                        : current?.busy
                          ? "发送后加入任务队列…"
                          : current
                            ? "继续这个对话…"
                            : "给 Agent 发送消息…"
                    }
                    placeholderTextColor={colors.muted}
                    multiline
                    underlineColorAndroid="transparent"
                    editable={!current?.archivedAt}
                    style={[
                      styles.composerInput,
                      Platform.OS === "web" &&
                        ({
                          outlineStyle: "none",
                          outlineWidth: 0,
                          boxShadow: "none",
                          WebkitAppearance: "none",
                        } as any),
                    ]}
                    maxLength={100000}
                    accessibilityLabel="任务消息"
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="发送消息"
                    disabled={
                      busy ||
                      (!draft.trim() && !files.length) ||
                      !connected ||
                      !agentId ||
                      !!current?.archivedAt
                    }
                    onPress={submit}
                    style={[
                      styles.send,
                      ((!draft.trim() && !files.length) ||
                        busy ||
                        !connected ||
                        !agentId ||
                        !!current?.archivedAt) && {
                        opacity: 0.4,
                      },
                    ]}
                  >
                    <Ionicons name="arrow-up" size={20} color="white" />
                  </Pressable>
                </View>
              </Glass>
            )}
            {!!current?.archivedAt && (
              <Text style={styles.chatFootnote}>
                已归档 · 在会话管理中恢复后可继续
              </Text>
            )}
          </KeyboardAvoidingView>
        )}
      </View>
      {(picker !== null || scanning) && (
        <Modal
          visible={picker !== null || scanning}
          transparent
          animationType={
            reduceMotion || presentedPicker === "sessions" ? "none" : "fade"
          }
          onRequestClose={() =>
            scanning ? setScanning(false) : setPicker(null)
          }
        >
          {scanning ? (
            <View style={{ flex: 1, backgroundColor: colors.strong }}>
              <PairingScanner
                onScan={connectCode}
                onCancel={() => setScanning(false)}
              />
            </View>
          ) : (
            <KeyboardAvoidingView
              behavior={Platform.OS === "ios" ? "padding" : undefined}
              style={[
                styles.sheetOverlay,
                { paddingHorizontal: Math.max(0, (width - appWidth) / 2) },
                presentedPicker === "sessions" && styles.drawerOverlay,
                (presentedPicker === "manage" ||
                  presentedPicker === "device") &&
                  styles.modalOverlay,
                presentedPicker === "more" && { backgroundColor: "#00000018" },
              ]}
            >
              <Pressable
                accessibilityLabel="关闭选择"
                accessibilityRole="button"
                style={StyleSheet.absoluteFill}
                onPress={() => setPicker(null)}
              />
              <Animated.View
                accessibilityViewIsModal
                role={Platform.OS === "web" ? "dialog" : undefined}
                accessibilityLabel={
                  presentedPicker === "sessions"
                    ? "会话列表"
                    : presentedPicker === "device"
                      ? "编辑设备"
                      : presentedPicker === "manage"
                        ? "编辑会话"
                        : "选择面板"
                }
                style={[
                  styles.sheet,
                  {
                    paddingBottom: inset.bottom + 20,
                    maxHeight: height - inset.top - inset.bottom - 24,
                  },
                  presentedPicker === "sessions" && [
                    styles.sessionDrawer,
                    {
                      width: Math.min(width * 0.86, 380),
                      height,
                      maxHeight: height,
                      paddingTop: inset.top + 18,
                      transform: [
                        {
                          translateX: drawerProgress.interpolate({
                            inputRange: [0, 1],
                            outputRange: [-Math.min(width * 0.86, 380), 0],
                          }),
                        },
                      ],
                    },
                  ],
                  presentedPicker === "more" && {
                    position: "absolute",
                    top: morePosition?.top ?? inset.top + 56,
                    right:
                      morePosition?.right ??
                      (width - appWidth) / 2 + pagePadding,
                    width: Math.min(appWidth - 24, 260),
                    borderRadius: 12,
                    paddingHorizontal: 6,
                    paddingTop: 6,
                    paddingBottom: 6,
                  },
                  (presentedPicker === "manage" ||
                    presentedPicker === "device") && [
                    styles.managementModal,
                    {
                      width: Math.min(width - 40, 420),
                      maxHeight: height - inset.top - inset.bottom - 48,
                    },
                  ],
                ]}
              >
                {presentedPicker !== "more" && (
                  <View style={styles.sheetHeader}>
                    <Text style={styles.sectionTitle}>
                      {
                        {
                          agent: "选择 Agent",
                          account: "选择账号实例",
                          workspace: "选择项目",
                          mode: "会话模式",
                          members: "群聊成员",
                          manage: "会话管理",
                          sessions: "切换会话",
                          projects: "电脑上的文件与文件夹",
                          device: "设备管理",
                          more: "更多",
                        }[presentedPicker || "agent"]
                      }
                    </Text>
                    <Pressable
                      accessibilityLabel="关闭选择"
                      accessibilityRole="button"
                      style={styles.iconButton}
                      onPress={() => setPicker(null)}
                    >
                      <Ionicons name="close" size={20} color={colors.text} />
                    </Pressable>
                  </View>
                )}
                <ScrollView keyboardShouldPersistTaps="handled">
                  {presentedPicker === "more" ? (
                    <View>
                      <Pressable
                        accessibilityRole="button"
                        style={styles.sheetOption}
                        onPress={() => openPage("device")}
                      >
                        <Ionicons
                          name="link-outline"
                          size={20}
                          color={colors.secondary}
                        />
                        <Text style={styles.sheetOptionText}>连接管理</Text>
                        <Text style={styles.smallMuted}>
                          {connected ? "已连接" : "未连接"}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        style={styles.sheetOption}
                        onPress={() => openPage("settings")}
                      >
                        <Ionicons
                          name="settings-outline"
                          size={20}
                          color={colors.secondary}
                        />
                        <Text style={styles.sheetOptionText}>设置</Text>
                      </Pressable>
                      {current && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="管理当前会话"
                          style={styles.sheetOption}
                          onPress={() => manage(current)}
                        >
                          <Ionicons
                            name="create-outline"
                            size={20}
                            color={colors.secondary}
                          />
                          <Text style={styles.sheetOptionText}>
                            管理当前会话
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  ) : presentedPicker === "device" ? (
                    <View style={{ gap: 16 }}>
                      <TextInput
                        accessibilityLabel="设备名称"
                        value={deviceName}
                        onChangeText={setDeviceName}
                        maxLength={60}
                        style={styles.linkInput}
                      />
                      <Action
                        title="保存名称"
                        disabled={busy || !deviceName.trim()}
                        onPress={() =>
                          void run(async () => {
                            await connection.renameDevice(
                              editingDevice,
                              deviceName,
                            );
                            openPage("device");
                          })
                        }
                      />
                      <Action
                        secondary
                        title="移除设备"
                        disabled={busy}
                        onPress={() => {
                          const remove = () =>
                            void run(async () => {
                              await connection.removeDevice(editingDevice);
                              openPage("device");
                            });
                          if (Platform.OS === "web") {
                            if (
                              window.confirm(
                                "移除这台设备？以后可重新扫码添加，不会停止电脑上正在运行的任务。",
                              )
                            )
                              remove();
                          } else
                            Alert.alert(
                              "移除设备",
                              "以后可重新扫码添加，不会停止电脑上正在运行的任务。",
                              [
                                { text: "取消", style: "cancel" },
                                {
                                  text: "移除",
                                  style: "destructive",
                                  onPress: remove,
                                },
                              ],
                            );
                        }}
                      />
                    </View>
                  ) : presentedPicker === "mode" ? (
                    <View style={{ gap: 12 }}>
                      {(
                        [
                          {
                            id: "single",
                            name: "任务",
                            description:
                              "交给一个 Agent 执行，随时查看进展与审批。",
                          },
                          {
                            id: "team",
                            name: "群聊",
                            description:
                              "选择电脑上已有的角色，让多位成员协作。",
                          },
                        ] as const
                      ).map((item) => (
                        <Pressable
                          key={item.id}
                          accessibilityRole="button"
                          accessibilityLabel={"切换为" + item.name}
                          disabled={busy || current?.busy}
                          style={styles.sheetOption}
                          onPress={() => void configure(item.id)}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={styles.sheetOptionText}>
                              {item.name}
                              {selectedMode === item.id ? " ✓" : ""}
                            </Text>
                            <Text style={styles.smallMuted}>
                              {item.description}
                            </Text>
                          </View>
                        </Pressable>
                      ))}
                    </View>
                  ) : presentedPicker === "members" ? (
                    <View style={{ gap: 12 }}>
                      {!state.snapshot.roles?.length && (
                        <Text style={styles.body}>
                          请先在电脑端配置角色并安装对应 Agent。
                        </Text>
                      )}
                      {(state.snapshot.roles || []).map((role) => (
                        <Pressable
                          key={role.id}
                          accessibilityRole="checkbox"
                          accessibilityState={{
                            checked: memberDraft.includes(role.id),
                          }}
                          accessibilityLabel={role.name}
                          style={styles.sheetOption}
                          onPress={() =>
                            setMemberDraft((value) =>
                              value.includes(role.id)
                                ? value.filter((id) => id !== role.id)
                                : [...value, role.id],
                            )
                          }
                        >
                          <Text style={styles.sheetOptionText}>
                            {role.name}
                          </Text>
                          <Ionicons
                            name={
                              memberDraft.includes(role.id)
                                ? "checkbox"
                                : "square-outline"
                            }
                            size={22}
                            color={colors.accent}
                          />
                        </Pressable>
                      ))}
                      <Action
                        title="保存成员"
                        disabled={busy || !memberDraft.length}
                        onPress={() =>
                          void configure(selectedMode, memberDraft)
                        }
                      />
                    </View>
                  ) : presentedPicker === "manage" && managed ? (
                    <View style={{ gap: 14 }}>
                      <TextInput
                        accessibilityLabel="会话名称"
                        value={rename}
                        onChangeText={setRename}
                        maxLength={120}
                        style={styles.linkInput}
                      />
                      <Action
                        title="保存名称"
                        disabled={busy || !rename.trim()}
                        onPress={() => manageAction("rename")}
                      />
                      <Action
                        secondary
                        title={managed.pinnedAt ? "取消置顶" : "置顶会话"}
                        disabled={busy}
                        onPress={() => manageAction("pin")}
                      />
                      <Action
                        secondary
                        title={managed.archivedAt ? "恢复会话" : "归档会话"}
                        disabled={busy || managed.busy}
                        onPress={() =>
                          manageAction(
                            managed.archivedAt ? "restore" : "archive",
                          )
                        }
                      />
                      <Action
                        secondary
                        title="删除会话"
                        disabled={busy || managed.busy}
                        onPress={deleteManaged}
                      />
                      {managed.busy && (
                        <Text style={styles.smallMuted}>
                          会话正在执行，请先停止任务再归档、删除或切换模式。
                        </Text>
                      )}
                    </View>
                  ) : presentedPicker === "sessions" ? (
                    <View>
                      {!connected && (
                        <Text style={styles.smallMuted}>
                          连接电脑后查看和切换会话
                        </Text>
                      )}
                      <Pressable
                        accessibilityRole="button"
                        style={styles.sheetOption}
                        onPress={() => {
                          clearFiles();
                          setSessionId("");
                          setTab("new");
                          setDraft("");
                          setPicker(null);
                        }}
                      >
                        <Ionicons
                          name="add-outline"
                          size={20}
                          color={colors.accent}
                        />
                        <Text style={styles.sheetOptionText}>新对话</Text>
                      </Pressable>
                      <TextInput
                        accessibilityLabel="搜索会话"
                        placeholder="搜索会话"
                        placeholderTextColor={colors.muted}
                        value={search}
                        onChangeText={setSearch}
                        style={[
                          styles.linkInput,
                          { marginVertical: 8, padding: 10 },
                        ]}
                      />
                      <View style={styles.filter}>
                        {(["all", "active", "archived"] as const).map(
                          (value) => (
                            <Pressable
                              key={value}
                              accessibilityRole="button"
                              accessibilityState={{
                                selected: filter === value,
                              }}
                              onPress={() => setFilter(value)}
                              style={[
                                styles.filterButton,
                                filter === value && styles.filterActive,
                              ]}
                            >
                              <Text style={styles.filterText}>
                                {value === "all"
                                  ? "全部"
                                  : value === "active"
                                    ? "进行中"
                                    : "已归档"}
                              </Text>
                            </Pressable>
                          ),
                        )}
                      </View>
                      {groupSessions(
                        state.snapshot.sessions.filter(
                          (session) =>
                            (filter === "archived"
                              ? !!session.archivedAt
                              : !session.archivedAt &&
                                (filter === "all" ||
                                  session.busy ||
                                  ["thinking", "approval"].includes(
                                    session.status,
                                  ))) &&
                            session.name
                              .toLowerCase()
                              .includes(search.toLowerCase()),
                        ),
                      ).map((group) => (
                        <View key={group.workspace.id}>
                          <Text
                            style={[
                              styles.smallMuted,
                              {
                                paddingHorizontal: 12,
                                paddingTop: 18,
                                paddingBottom: 6,
                              },
                            ]}
                          >
                            {group.workspace.name}
                          </Text>
                          {group.sessions.map((session) => (
                            <Pressable
                              key={session.id}
                              accessibilityRole="button"
                              accessibilityLabel={`打开会话：${session.name}`}
                              accessibilityState={{
                                selected: session.id === sessionId,
                                disabled: !connected,
                              }}
                              disabled={!connected}
                              style={[
                                styles.sheetOption,
                                session.id === sessionId && {
                                  backgroundColor: colors.brandSoft,
                                },
                              ]}
                              onPress={() => {
                                open(session);
                                setPicker(null);
                              }}
                            >
                              <Ionicons
                                name="chatbubble-outline"
                                size={18}
                                color={colors.muted}
                              />
                              <Text
                                numberOfLines={1}
                                style={styles.sheetOptionText}
                              >
                                {session.pinnedAt ? "置顶 · " : ""}
                                {session.name}
                              </Text>
                              {session.id === sessionId && (
                                <Ionicons
                                  name="checkmark"
                                  size={18}
                                  color={colors.accent}
                                />
                              )}
                            </Pressable>
                          ))}
                        </View>
                      ))}
                      {!state.snapshot.sessions.length && (
                        <Text style={styles.empty}>还没有会话</Text>
                      )}
                    </View>
                  ) : presentedPicker === "projects" ? (
                    <View style={{ gap: 8 }}>
                      <Text style={styles.smallMuted}>
                        {directory?.name || "用户目录"}
                      </Text>
                      {directory?.parent && (
                        <Action
                          secondary
                          title="上一级目录"
                          disabled={directoryBusy}
                          onPress={() => void browseProjects(directory.parent!)}
                        />
                      )}
                      {directoryBusy ? (
                        <ActivityIndicator color={colors.accent} />
                      ) : (
                        directory?.entries.map((entry) => (
                          <Pressable
                            key={entry.path}
                            style={styles.sheetOption}
                            onPress={() =>
                              void (entry.kind === "file"
                                ? selectProject(entry.path)
                                : browseProjects(entry.path))
                            }
                          >
                            <Ionicons
                              name={
                                entry.kind === "file"
                                  ? "document-outline"
                                  : "folder-outline"
                              }
                              size={20}
                              color={colors.accent}
                            />
                            <Text
                              numberOfLines={1}
                              style={styles.sheetOptionText}
                            >
                              {entry.name}
                            </Text>
                            <Ionicons
                              name="chevron-forward"
                              size={16}
                              color={colors.muted}
                            />
                          </Pressable>
                        ))
                      )}
                      {directory && (
                        <Action
                          title="使用当前文件夹"
                          disabled={directoryBusy}
                          onPress={() => void selectProject()}
                        />
                      )}
                    </View>
                  ) : presentedPicker === "account" ? (
                    [
                      { id: "", name: "默认账号" },
                      ...(state.snapshot.providerInstances || []).filter(
                        (item) => item.agentId === agentId,
                      ),
                    ].map((item) => (
                      <Pressable
                        key={item.id}
                        accessibilityRole="button"
                        style={styles.sheetOption}
                        onPress={() => {
                          setProviderInstanceId(item.id);
                          setPicker(null);
                        }}
                      >
                        <Ionicons
                          name="person-outline"
                          size={19}
                          color={colors.accent}
                        />
                        <Text style={styles.sheetOptionText}>{item.name}</Text>
                        {providerInstanceId === item.id && (
                          <Ionicons
                            name="checkmark"
                            size={19}
                            color={colors.accent}
                          />
                        )}
                      </Pressable>
                    ))
                  ) : presentedPicker === "agent" ? (
                    state.snapshot.agents.length ? (
                      state.snapshot.agents.map((a) => (
                        <Pressable
                          key={a.id}
                          accessibilityRole="button"
                          onPress={() => {
                            setAgent(a.id);
                            setProviderInstanceId("");
                            setPicker(null);
                          }}
                          style={styles.sheetOption}
                        >
                          <Ionicons
                            name="terminal-outline"
                            size={19}
                            color={colors.accent}
                          />
                          <Text style={styles.sheetOptionText}>{a.name}</Text>
                          {agentId === a.id && (
                            <Ionicons
                              name="checkmark"
                              size={19}
                              color={colors.accent}
                            />
                          )}
                        </Pressable>
                      ))
                    ) : (
                      <Text style={styles.empty}>
                        连接电脑后，显示已安装的 Agent。
                      </Text>
                    )
                  ) : (
                    <>
                      <Action
                        secondary
                        title="浏览电脑目录"
                        icon="folder-open-outline"
                        disabled={!connected}
                        onPress={() => void browseProjects()}
                      />
                      {[
                        { id: "", name: "无项目" },
                        ...state.snapshot.workspaces,
                      ].map((w) => (
                        <Pressable
                          key={w.id}
                          accessibilityRole="button"
                          onPress={() => {
                            setWorkspace(w.id);
                            setPicker(null);
                          }}
                          style={styles.sheetOption}
                        >
                          <Ionicons
                            name="folder-outline"
                            size={19}
                            color={colors.muted}
                          />
                          <Text style={styles.sheetOptionText}>{w.name}</Text>
                          {workspaceId === w.id && (
                            <Ionicons
                              name="checkmark"
                              size={19}
                              color={colors.accent}
                            />
                          )}
                        </Pressable>
                      ))}
                    </>
                  )}
                </ScrollView>
              </Animated.View>
            </KeyboardAvoidingView>
          )}
        </Modal>
      )}
    </View>
  );
}
export default function App() {
  return (
    <SafeAreaProvider style={{ backgroundColor: colors.canvas }}>
      <Mobile />
    </SafeAreaProvider>
  );
}
