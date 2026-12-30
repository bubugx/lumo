import React, { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Crypto from "expo-crypto";
import type { CollaborationTask, CollaborationTeam } from "@lumo/protocol/team-collaboration";
import {
  teamChatMentionPattern,
  teamChatMessageReference,
  type TeamChatMessage,
  type TeamChatState,
} from "@lumo/protocol/team-chat";
import { readMentionShortcode } from "@lumo/protocol/message-text";
import type { MentionCandidate } from "@lumo/ui/mention-suggestions";
import Ionicons from "./MobileIcon";
import { Pressable } from "./MobileControls";
import { MobilePageHeader } from "./MobilePageHeader";
import { connectionMessage, localize } from "./mobile-copy";
import { useMobileTheme } from "./mobile-theme";
import { useBrowserOverlayBack } from "./navigation";
import { TeamChatComposer } from "./TeamChatComposer";
import {
  emptyChat,
  emptyTeamDraft,
  lumoChatMention,
  makeTeamChatDraft,
  openTeamChatFile,
  pickTeamChatFiles,
  plainTeamChatText,
  submitTeamChat,
  teamChatCall,
  type MobileTeamDraft,
} from "./team-chat";

export function TeamChat({
  header,
  deviceId,
  connected,
  foreground,
  visible,
  team,
  self,
  tasks,
  initialDraft,
  saveDraft,
}: {
  header: ReactNode;
  deviceId: string;
  connected: boolean;
  foreground: boolean;
  visible: boolean;
  team: CollaborationTeam;
  self: string;
  tasks: CollaborationTask[];
  initialDraft?: MobileTeamDraft;
  saveDraft: (draft: MobileTeamDraft) => void;
}) {
  const { colors } = useMobileTheme();
  const [state, setState] = useState<TeamChatState>();
  const [older, setOlder] = useState<TeamChatMessage[]>([]);
  const [hasOlder, setHasOlder] = useState<boolean>();
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [draft, setDraft] = useState(initialDraft ?? emptyTeamDraft);
  const [busy, setBusy] = useState(false);
  const [paging, setPaging] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [taskId, setTaskId] = useState<string>();
  const [aboveRoom, setAboveRoom] = useState(0);
  const [showLatest, setShowLatest] = useState(false);
  const seen = useRef(0);
  const inFlight = useRef(false);
  const lastSend = useRef<{ draft: MobileTeamDraft; commandId: string }>(undefined);
  const scroll = useRef<ScrollView>(null);
  const follow = useRef(true);
  const content = useRef({ height: 0, offset: 0 });
  const preserveOffset = useRef<{ height: number; offset: number }>(undefined);
  const rowPositions = useRef(new Map<string, number>());
  const draftRef = useRef(draft);
  const { messages: latest, pending } = state ?? emptyChat;
  const messages = [
    ...new Map([...older, ...latest].map((message) => [message.id, message])).values(),
  ].sort((a, b) => a.seq - b.seq);
  const newest = latest.at(-1)?.seq ?? 0;
  const names = new Map(team.members.map((member) => [member.id, member.name]));
  const members = team.members.filter((member) => member.id !== self && !member.accessDisabled);
  const assignedTasks = tasks.filter((task) => task.teamId === team.id);
  const task = assignedTasks.find(({ id }) => id === taskId);
  const closeTask = () => setTaskId(undefined);
  const reply = messages.find((message) => message.id === draft.replyTo);
  const scrollToLatest = () => {
    follow.current = true;
    setShowLatest(false);
    scroll.current?.scrollToEnd({ animated: false });
  };

  const updateDraft = (value: MobileTeamDraft) => {
    draftRef.current = value;
    setDraft(value);
    saveDraft(value);
  };
  const choices: MentionCandidate[] = [
    ...members.map(({ id, name }) => ({ id, name, description: localize("成员", "Member") })),
    {
      id: lumoChatMention,
      name: localize("Lumo 管家", "Lumo Assistant"),
      description: localize("整理群聊", "Summarize chat"),
      kind: "lumo",
    },
    ...assignedTasks.map(({ id, title }) => ({
      id: "task:" + id,
      name: title,
      description: localize("团队任务", "Team task"),
      kind: "team-task",
    })),
    ...[...messages].reverse().flatMap((message) => [
      {
        id: "chat-message:" + message.id,
        name:
          plainTeamChatText(message.text).slice(0, 90) ||
          localize("附件消息", "Attachment message"),
        description: localize("群消息", "Team message"),
        kind: "team-message",
      },
      ...(message.attachments ?? []).map((file, index) => ({
        id: "chat-file:" + index + ":" + message.id,
        name: file.name,
        description: localize("群附件", "Team attachment"),
        kind: "team-file",
      })),
    ]),
    ...members.map(({ id, name }) => ({
      id: "chat-agent:" + id,
      name: localize("{1}的智能体", "{1}'s agent", name),
      description: localize("由对方开启代答", "Requires opt-in"),
      kind: "team-agent",
    })),
  ];
  useEffect(() => {
    if (!connected || !foreground) return;
    let live = true;
    let polling = false;
    async function refresh() {
      if (polling) return;
      polling = true;
      try {
        const chat = await teamChatCall<TeamChatState>(deviceId, "team_chat_state", {
          teamId: team.id,
        });
        if (live) {
          setState(chat);
          setError("");
        }
      } catch (reason) {
        if (live) {
          setState(undefined);
          setOlder([]);
          setHasOlder(undefined);
          setError(connectionMessage(reason instanceof Error ? reason.message : String(reason)));
        }
      } finally {
        polling = false;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 1600);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [deviceId, team.id, connected, foreground]);

  useEffect(() => {
    if (
      !connected ||
      !foreground ||
      !visible ||
      error ||
      task ||
      !newest ||
      showLatest ||
      newest <= seen.current
    )
      return;
    seen.current = newest;
    void teamChatCall(deviceId, "team_chat_read", { teamId: team.id, seq: newest }).catch(() => {
      if (seen.current === newest) seen.current = 0;
    });
  }, [state, newest, showLatest, connected, foreground, visible, error, task?.id]);
  useBrowserOverlayBack(!!task, closeTask);
  useEffect(() => {
    if (!task || Platform.OS === "web") return;
    const close = BackHandler.addEventListener("hardwareBackPress", () => {
      setTaskId(undefined);
      return true;
    });
    return () => close.remove();
  }, [task?.id]);

  async function loadOlder() {
    const before = messages[0]?.seq;
    if (!connected || paging || !before) return;
    setPaging(true);
    setActionError("");
    try {
      const page = await teamChatCall<TeamChatState>(deviceId, "team_chat_state", {
        teamId: team.id,
        before,
      });
      if (page.messages.length && !follow.current) preserveOffset.current = { ...content.current };
      setOlder((previous) => [...page.messages, ...previous]);
      setHasOlder(page.hasOlder);
    } catch (reason) {
      setActionError(connectionMessage(reason instanceof Error ? reason.message : String(reason)));
    } finally {
      setPaging(false);
    }
  }
  async function send() {
    if (
      inFlight.current ||
      busy ||
      !connected ||
      !state ||
      error ||
      (!draft.text.trim() && !draft.files.length)
    )
      return;
    inFlight.current = true;
    setBusy(true);
    setActionError("");
    try {
      if (lastSend.current?.draft !== draft)
        lastSend.current = { draft, commandId: Crypto.randomUUID() };
      await submitTeamChat(
        deviceId,
        team.id,
        makeTeamChatDraft(draft, lastSend.current.commandId, new Set(names.keys())),
      );
      lastSend.current = undefined;
      updateDraft(emptyTeamDraft);
      scrollToLatest();
    } catch (reason) {
      setActionError(connectionMessage(reason instanceof Error ? reason.message : String(reason)));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function addFiles() {
    if (inFlight.current || busy) return;
    inFlight.current = true;
    setBusy(true);
    setActionError("");
    try {
      const previous = draftRef.current.files;
      const files = await pickTeamChatFiles(previous);
      if (previous !== files) updateDraft({ ...draftRef.current, files });
    } catch (reason) {
      setActionError(connectionMessage(reason instanceof Error ? reason.message : String(reason)));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const jumpTo = (id: string) => {
    const y = rowPositions.current.get(id);
    if (y !== undefined) scroll.current?.scrollTo({ y, animated: false });
  };
  const openTask = (id: string) => {
    Keyboard.dismiss();
    setTaskId(id);
  };
  const timeline = [
    ...messages,
    ...pending.filter((item) => !messages.some(({ id }) => id === item.id)),
  ];
  return (
    <>
      {task ? (
        <MobilePageHeader
          title={localize("团队任务", "Team task")}
          leading={{
            icon: "chevron-back",
            label: localize("返回群聊", "Back to team chat"),
            onPress: closeTask,
          }}
        />
      ) : (
        header
      )}
      <View style={s.thread}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={[s.thread, task && s.hiddenThread]}
          pointerEvents={task ? "none" : "auto"}
          {...(Platform.OS === "web" && task ? { inert: true } : {})}
          aria-hidden={!!task || undefined}
          importantForAccessibility={task ? "no-hide-descendants" : undefined}
        >
          <ScrollView
            ref={scroll}
            testID="mobile-team-chat-messages"
            style={s.thread}
            onLayout={({ nativeEvent }) => {
              setAboveRoom(nativeEvent.layout.height);
              if (follow.current) scrollToLatest();
            }}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={32}
            onScroll={({ nativeEvent: event }) => {
              content.current.offset = event.contentOffset.y;
              follow.current =
                event.contentSize.height - event.layoutMeasurement.height - event.contentOffset.y <
                40;
              setShowLatest(!follow.current);
            }}
            onContentSizeChange={(_, height) => {
              content.current.height = height;
              const previous = preserveOffset.current;
              preserveOffset.current = undefined;
              if (previous)
                scroll.current?.scrollTo({
                  y: previous.offset + height - previous.height,
                  animated: false,
                });
              else if (follow.current) scrollToLatest();
            }}
            contentContainerStyle={s.messages}
          >
            {(hasOlder ?? state?.hasOlder) && (
              <Pressable
                accessibilityRole="button"
                onPress={() => void loadOlder()}
                disabled={paging || !connected}
                style={s.centerAction}
              >
                <Text style={{ color: colors.accent }}>
                  {paging
                    ? localize("正在加载…", "Loading…")
                    : localize("加载更早消息", "Load earlier messages")}
                </Text>
              </Pressable>
            )}
            {!state && connected && !error && (
              <ActivityIndicator style={{ margin: 18 }} color={colors.accent} />
            )}
            {!!state && !timeline.length && (
              <Text style={{ color: colors.muted, marginTop: 40, textAlign: "center" }}>
                {localize("暂无群消息", "No team messages yet")}
              </Text>
            )}
            {timeline.map((message) => {
              const selfMessage = message.author === self && !message.agent;
              const quoted = messages.find(({ id }) => id === message.replyTo);
              const sent = "seq" in message;
              const hasMention = message.mentions?.includes(self);
              const date = new Date(message.at);
              return (
                <View
                  key={message.id}
                  onLayout={({ nativeEvent }) =>
                    rowPositions.current.set(message.id, nativeEvent.layout.y)
                  }
                  style={[s.message, selfMessage && { alignItems: "flex-end" }]}
                >
                  <View style={s.messageMeta}>
                    <Text
                      numberOfLines={1}
                      style={{ color: colors.text, fontWeight: "600", flexShrink: 1 }}
                    >
                      {message.agent === "lumo"
                        ? localize("Lumo 管家", "Lumo Assistant")
                        : (names.get(message.author) ?? localize("团队成员", "Team member"))}
                    </Text>
                    {message.agent === "member" && (
                      <Text style={{ color: colors.muted }}>{localize("智能体", "Agent")}</Text>
                    )}
                    <Text style={s.metaText(colors.muted)}>
                      {date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                    </Text>
                  </View>
                  <View
                    style={[
                      s.bubble,
                      { backgroundColor: selfMessage ? colors.brandSoft : colors.hover },
                    ]}
                  >
                    {!!message.replyTo && (
                      <Pressable
                        accessibilityRole={quoted ? "button" : undefined}
                        disabled={!quoted}
                        onPress={() => jumpTo(message.replyTo!)}
                        style={[s.quote, { borderColor: colors.inputBorder }]}
                      >
                        <Text numberOfLines={2} style={{ color: colors.secondary }}>
                          {quoted
                            ? (names.get(quoted.author) ?? "") +
                              " · " +
                              plainTeamChatText(quoted.text)
                            : localize("引用了一条群消息", "Replied to a team message")}
                        </Text>
                      </Pressable>
                    )}
                    {!!message.text && (
                      <Text selectable style={[s.body, { color: colors.text }]}>
                        {message.text.split(teamChatMentionPattern).map((piece, index) => {
                          const { id, label } = index % 2 ? readMentionShortcode(piece) : {};
                          if (!id || !label) return piece;
                          if (
                            id.startsWith("task:") &&
                            message.taskRefs?.includes(id.slice(5)) &&
                            assignedTasks.some((task) => task.id === id.slice(5))
                          )
                            return (
                              <Text
                                key={index}
                                accessibilityRole="link"
                                style={{ color: colors.messageLink }}
                                onPress={() => openTask(id.slice(5))}
                              >
                                {label}
                              </Text>
                            );
                          const reference = teamChatMessageReference(id);
                          if (
                            reference &&
                            message.messageRefs?.includes(reference) &&
                            messages.some(({ id }) => id === reference)
                          )
                            return (
                              <Text
                                key={index}
                                accessibilityRole="link"
                                style={{ color: colors.messageLink }}
                                onPress={() => jumpTo(reference)}
                              >
                                {label}
                              </Text>
                            );
                          return (
                            <Text key={index} style={{ color: colors.accent }}>
                              {id.startsWith("task:") || reference ? label : "@" + label}
                            </Text>
                          );
                        })}
                      </Text>
                    )}
                    {message.attachments?.map((file, index) => (
                      <Pressable
                        key={index}
                        accessibilityRole="button"
                        accessibilityLabel={localize("下载 {1}", "Download {1}", file.name)}
                        disabled={!sent || !connected || fileBusy}
                        onPress={() => {
                          setFileBusy(true);
                          setActionError("");
                          void openTeamChatFile(deviceId, team.id, message.id, index, file)
                            .catch((reason) => setActionError(connectionMessage(String(reason))))
                            .finally(() => setFileBusy(false));
                        }}
                        style={[
                          s.fileRow,
                          { borderColor: colors.border, backgroundColor: colors.surface },
                        ]}
                      >
                        <Ionicons name="document-outline" size={17} color={colors.accent} />
                        <View style={{ flex: 1 }}>
                          <Text style={{ color: colors.text }} numberOfLines={2}>
                            {file.name}
                          </Text>
                          <Text style={s.metaText(colors.muted)}>
                            {Math.max(1, Math.ceil(file.size / 1024))} KB
                          </Text>
                        </View>
                        <Ionicons name="download-outline" size={18} color={colors.secondary} />
                      </Pressable>
                    ))}
                  </View>
                  {sent ? (
                    <View style={s.messageMeta}>
                      {hasMention && (
                        <Text style={s.metaText(colors.accent)}>
                          {localize("提到了你", "Mentioned you")}
                        </Text>
                      )}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={localize("回复", "Reply")}
                        onPress={() => updateDraft({ ...draftRef.current, replyTo: message.id })}
                        disabled={busy}
                        style={s.replyAction}
                      >
                        <Ionicons name="arrow-undo-outline" size={13} color={colors.secondary} />
                        <Text style={s.metaText(colors.secondary)}>
                          {localize("回复", "Reply")}
                        </Text>
                      </Pressable>
                    </View>
                  ) : (
                    <Text style={s.metaText(message.error ? colors.danger : colors.muted)}>
                      {message.error ||
                        localize("等待团队节点确认", "Waiting for team confirmation")}
                    </Text>
                  )}
                </View>
              );
            })}
          </ScrollView>
          {showLatest && (
            <Pressable accessibilityRole="button" onPress={scrollToLatest} style={s.centerAction}>
              <Text style={{ color: colors.accent }}>
                {localize("回到最新消息", "Jump to latest")}
              </Text>
            </Pressable>
          )}
          {(!connected || error || actionError) && (
            <Text accessibilityLiveRegion="polite" style={[s.notice, { color: colors.danger }]}>
              {!connected
                ? localize("电脑未连接，重连后可继续群聊", "Reconnect to the computer to continue")
                : error || actionError}
            </Text>
          )}
          <TeamChatComposer
            draft={draft}
            update={updateDraft}
            reply={
              reply &&
              (names.get(reply.author) ?? "") +
                " · " +
                (plainTeamChatText(reply.text) || localize("附件", "Attachment"))
            }
            choices={choices}
            disabled={!connected || !!error || !state || busy}
            busy={busy}
            aboveRoom={aboveRoom}
            onFiles={() => void addFiles()}
            onSend={() => void send()}
          />
        </KeyboardAvoidingView>
        {!!task && (
          <View
            testID="mobile-team-task-detail"
            style={[StyleSheet.absoluteFill, s.taskOverlay, { backgroundColor: colors.surface }]}
          >
            <ScrollView contentContainerStyle={s.taskContent}>
              <Text accessibilityRole="header" style={[s.taskTitle, { color: colors.text }]}>
                {task.title}
              </Text>
              <Text style={{ color: colors.secondary }}>
                {localize("负责人", "Assignee")} ·{" "}
                {names.get(task.assignee) || localize("未指派", "Unassigned")}
              </Text>
              <Text selectable style={[s.body, { color: colors.text }]}>
                {task.instruction}
              </Text>
              {!!task.progress && (
                <Text selectable style={[s.body, { color: colors.secondary }]}>
                  {task.progress}
                </Text>
              )}
            </ScrollView>
          </View>
        )}
      </View>
    </>
  );
}

const s = {
  ...StyleSheet.create({
    thread: { flex: 1, minHeight: 0 },
    hiddenThread: { opacity: 0 },
    messages: { paddingTop: 10, paddingBottom: 6, gap: 8 },
    message: { alignItems: "flex-start", gap: 4 },
    messageMeta: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 7,
      maxWidth: "92%",
    },
    bubble: {
      maxWidth: "94%",
      minWidth: 48,
      borderRadius: 14,
      paddingHorizontal: 11,
      paddingVertical: 8,
      gap: 6,
    },
    body: { fontSize: 16, lineHeight: 23 },
    replyAction: {
      minHeight: 44,
      minWidth: 48,
      flexDirection: "row",
      gap: 4,
      alignItems: "center",
      paddingHorizontal: 4,
    },
    quote: { paddingStart: 8, borderStartWidth: 2 },
    fileRow: {
      minHeight: 48,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderWidth: 1,
      padding: 8,
      borderRadius: 9,
    },
    centerAction: { minHeight: 44, alignItems: "center", justifyContent: "center" },
    notice: { fontSize: 13, lineHeight: 18, padding: 6 },
    taskOverlay: { zIndex: 5 },
    taskContent: { gap: 14, padding: 16 },
    taskTitle: { fontSize: 21, fontWeight: "700" },
  }),
  metaText: (color: string) => ({ color, fontSize: 12 }),
};
