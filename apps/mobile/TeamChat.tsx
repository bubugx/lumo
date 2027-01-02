import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  type TextInput,
  View,
} from "react-native";
import * as Crypto from "expo-crypto";
import {
  teamDiscussionStatus,
  type CollaborationProfile,
  type CollaborationTask,
  type CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import {
  applyTeamChatRecalls,
  teamChatDates,
  teamChatMentionPattern,
  teamChatMessageReference,
  type TeamChatHistory,
  type TeamChatMessage,
  type TeamChatState,
} from "@lumo/protocol/team-chat";
import { readMentionShortcode } from "@lumo/protocol/message-text";
import type { MentionCandidate } from "@lumo/ui/mention-suggestions";
import Ionicons from "./MobileIcon";
import { Pressable, ScrollLatestButton } from "./MobileControls";
import { MemberTeamTasks, memberTeamTaskStageName } from "./MemberTeamTasks";
import { connectionMessage, localize } from "./mobile-copy";
import { useMobileLocale } from "./mobile-language";
import { useMobileTheme } from "./mobile-theme";
import { TeamChatAttachment } from "./TeamChatAttachment";
import { TeamChatComposer } from "./TeamChatComposer";
import { TeamMemberAvatar } from "./TeamMemberAvatar";
import {
  emptyChat,
  emptyTeamDraft,
  lumoChatMention,
  makeTeamChatDraft,
  pickTeamChatFiles,
  plainTeamChatText,
  submitTeamChat,
  teamChatCall,
  type MobileTeamDraft,
} from "./team-chat";

function TeamChatTaskCard({
  task,
  assignee,
  open,
}: {
  task: CollaborationTask;
  assignee?: CollaborationProfile;
  open: () => void;
}) {
  const { colors } = useMobileTheme();
  const stage = memberTeamTaskStageName(task.stage, task.assignee);
  const stageColor =
    task.stage === "done"
      ? colors.mint
      : task.stage === "running" || task.stage === "review"
        ? colors.messageLink
        : colors.secondary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[task.title, stage, assignee?.name].filter(Boolean).join(", ")}
      onPress={open}
      style={[s.taskCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <View aria-hidden style={[s.taskCardIcon, { backgroundColor: colors.hover }]}>
        <Ionicons name="clipboard-outline" size={17} color={colors.messageLink} />
      </View>
      <View style={s.taskCardContent}>
        <Text style={[s.taskCardTitle, { color: colors.text }]}>{task.title}</Text>
        <View style={s.taskCardMeta}>
          <Text style={[s.taskCardStage, { backgroundColor: colors.hover, color: stageColor }]}>
            {stage}
          </Text>
          {assignee && (
            <View style={s.taskCardAssignee}>
              <TeamMemberAvatar {...assignee} size={16} />
              <Text numberOfLines={1} style={[s.metaText(colors.secondary), s.locationText]}>
                {assignee.name}
              </Text>
            </View>
          )}
        </View>
      </View>
      <View aria-hidden>
        <Ionicons name="arrow-forward" size={15} color={colors.muted} />
      </View>
    </Pressable>
  );
}

export function TeamChat({
  header,
  deviceId,
  connected,
  foreground,
  visible,
  deliveryAvailable,
  taskVersion,
  pageInset = 0,
  team,
  self,
  tasks,
  initialMessageId,
  initialDraft,
  saveDraft,
}: {
  header: ReactNode;
  deviceId: string;
  connected: boolean;
  foreground: boolean;
  visible: boolean;
  deliveryAvailable: boolean;
  taskVersion?: number;
  pageInset?: number;
  team: CollaborationTeam;
  self: string;
  tasks: CollaborationTask[];
  initialMessageId?: string;
  initialDraft?: MobileTeamDraft;
  saveDraft: (draft: MobileTeamDraft) => void;
}) {
  const { colors } = useMobileTheme();
  const locale = useMobileLocale();
  const dates = useMemo(() => teamChatDates(locale), [locale]);
  const currentYear = new Date().getFullYear();
  const [state, setState] = useState<TeamChatState>();
  const [older, setOlder] = useState<TeamChatMessage[]>([]);
  const [hasOlder, setHasOlder] = useState<boolean>();
  const [history, setHistory] = useState<TeamChatHistory>();
  const [location, setLocation] = useState<{ id: string }>();
  const [highlighted, setHighlighted] = useState("");
  const [locationError, setLocationError] = useState("");
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [draft, setDraft] = useState(initialDraft ?? emptyTeamDraft);
  const [busy, setBusy] = useState(false);
  const [recalling, setRecalling] = useState<string>();
  const [recalled, setRecalled] = useState<string[]>([]);
  const [paging, setPaging] = useState(false);
  const [taskId, setTaskId] = useState<string>();
  const [aboveRoom, setAboveRoom] = useState(0);
  const [viewportBottom, setViewportBottom] = useState(0);
  const [roomWidth, setRoomWidth] = useState(0);
  const [imageWindow, setImageWindow] = useState(0);
  const [, setAttachmentLayout] = useState(0);
  const cardBubbleWidth = Math.min(304, roomWidth * 0.84, Math.max(0, roomWidth - 38));
  const composer = useRef<TextInput>(null);
  const [atBottom, setAtBottom] = useState(true);
  const seen = useRef(0);
  const inFlight = useRef(false);
  const lastSend = useRef<{ draft: MobileTeamDraft; commandId: string }>(undefined);
  const scroll = useRef<ScrollView>(null);
  const follow = useRef(!initialMessageId);
  const scrollRequest = useRef<string | undefined>(undefined);
  const timelineGeneration = useRef(0);
  const content = useRef({ height: 0, offset: 0 });
  const preserveOffset = useRef<{ height: number; offset: number }>(undefined);
  const rowPositions = useRef(new Map<string, { y: number; height: number }>());
  const draftRef = useRef(draft);
  const { messages: latest, pending } = state ?? emptyChat;
  const messages = applyTeamChatRecalls(
    history?.messages ??
      [...new Map([...older, ...latest].map((message) => [message.id, message])).values()].sort(
        (a, b) => a.seq - b.seq,
      ),
    [...recalled, ...(state?.recalledIds ?? [])],
  );
  const recallFrom = useRef<number | undefined>(undefined);
  recallFrom.current = messages[0]?.seq;
  const locateReady = !!state && connected && foreground && visible && !error;
  const locationLoaded = !!location && messages.some(({ id }) => id === location.id);
  const newest = latest.at(-1)?.seq ?? 0;
  const hasLaterMessages =
    !!history && (history.hasNewer || newest > (messages.at(-1)?.seq ?? 0) || pending.length > 0);
  const authors = new Map(team.members.map((member) => [member.id, member]));
  const names = new Map(team.members.map((member) => [member.id, member.name]));
  const members = team.members.filter((member) => member.id !== self && !member.accessDisabled);
  const assignedTasks = tasks.filter((task) => task.teamId === team.id);
  const tasksById = new Map(assignedTasks.map((task) => [task.id, task]));
  const topics = new Map(
    assignedTasks.flatMap((task) =>
      (task.threads ?? []).flatMap((thread) =>
        thread.chatMessageId ? [[thread.chatMessageId, { task, thread }] as const] : [],
      ),
    ),
  );
  const task = taskId ? tasksById.get(taskId) : undefined;
  const closeTask = () => setTaskId(undefined);
  const reply = messages.find((message) => message.id === draft.replyTo);
  const scrollToLatest = () => {
    follow.current = true;
    setAtBottom(true);
    scroll.current?.scrollToEnd({ animated: false });
  };
  function showLatestMessages() {
    timelineGeneration.current++;
    scrollRequest.current = undefined;
    setLocation(undefined);
    setHighlighted("");
    setLocationError("");
    setHistory(undefined);
    scrollToLatest();
  }
  function locateMessage(id: string) {
    timelineGeneration.current++;
    follow.current = false;
    preserveOffset.current = undefined;
    scrollRequest.current = undefined;
    setLocationError("");
    setLocation({ id });
  }
  function revealMessage() {
    const id = scrollRequest.current;
    const row = id ? rowPositions.current.get(id) : undefined;
    if (!id || !row || !scroll.current) return;
    scrollRequest.current = undefined;
    follow.current = false;
    const y = Math.max(0, row.y - 12);
    scroll.current.scrollTo({ y, animated: false });
    setImageWindow(Math.floor(y / 100) * 100);
    setHighlighted(id);
    setLocation(undefined);
  }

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
      description: localize("整理群聊并创建待办", "Summarize the chat and create tasks"),
      kind: "lumo",
    },
    ...assignedTasks.map(({ id, title }) => ({
      id: "task:" + id,
      name: title,
      description: localize("团队任务", "Team task"),
      kind: "team-task",
    })),
    ...messages
      .filter((message) => !message.recalled)
      .reverse()
      .flatMap((message) => [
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
          ...(recallFrom.current === undefined ? {} : { recallFrom: recallFrom.current }),
        });
        if (live) {
          setState(chat);
          setError("");
        }
      } catch (reason) {
        if (live) {
          timelineGeneration.current++;
          setState(undefined);
          setOlder([]);
          setHasOlder(undefined);
          setHistory(undefined);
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
    if (initialMessageId) locateMessage(initialMessageId);
  }, [initialMessageId]);

  useEffect(() => {
    if (!location || !locateReady || locationLoaded || locationError || task) return;
    const targetId = location.id;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function loadLocation(attempt: number) {
      try {
        const next = await teamChatCall<TeamChatHistory>(deviceId, "team_chat_history", {
          teamId: team.id,
          around: targetId,
        });
        if (!active) return;
        if (next.messages.some(({ id }) => id === targetId)) {
          rowPositions.current.clear();
          setHistory(next);
        } else if (attempt < 3) {
          // A just-published topic can arrive on the member's chat channel
          // after the updated task and its receipt are visible.
          retry = setTimeout(() => void loadLocation(attempt + 1), 1100);
        } else {
          setLocationError(localize("暂时无法定位这条群消息", "Couldn’t find this team message"));
        }
      } catch (reason) {
        if (active)
          setLocationError(
            connectionMessage(reason instanceof Error ? reason.message : String(reason)),
          );
      }
    }
    void loadLocation(1);
    return () => {
      active = false;
      clearTimeout(retry);
    };
  }, [deviceId, team.id, locateReady, location, locationLoaded, locationError, task]);

  useLayoutEffect(() => {
    if (!location || !locationLoaded || !visible || task) return;
    scrollRequest.current = location.id;
    const frame = requestAnimationFrame(revealMessage);
    return () => cancelAnimationFrame(frame);
  }, [location, locationLoaded, visible, task]);

  useEffect(() => {
    if (
      !connected ||
      !foreground ||
      !visible ||
      error ||
      task ||
      history ||
      location ||
      !newest ||
      !atBottom ||
      newest <= seen.current
    )
      return;
    seen.current = newest;
    void teamChatCall(deviceId, "team_chat_read", { teamId: team.id, seq: newest }).catch(() => {
      if (seen.current === newest) seen.current = 0;
    });
  }, [state, newest, atBottom, connected, foreground, visible, error, task?.id, history, location]);
  async function loadOlder() {
    const before = messages[0]?.seq;
    if (!connected || paging || !before) return;
    const generation = timelineGeneration.current;
    setPaging(true);
    setActionError("");
    try {
      const page = await teamChatCall<TeamChatState>(deviceId, "team_chat_state", {
        teamId: team.id,
        before,
      });
      if (generation !== timelineGeneration.current) return;
      if (page.messages.length && !follow.current) preserveOffset.current = { ...content.current };
      if (history) {
        setHistory({
          ...history,
          messages: [...page.messages, ...history.messages],
          hasOlder: !!page.hasOlder,
        });
      } else {
        setOlder((previous) => [...page.messages, ...previous]);
        setHasOlder(page.hasOlder);
      }
    } catch (reason) {
      if (generation === timelineGeneration.current)
        setActionError(
          connectionMessage(reason instanceof Error ? reason.message : String(reason)),
        );
    } finally {
      setPaging(false);
    }
  }
  async function loadNewer() {
    const after = history?.messages.at(-1)?.seq;
    if (!connected || paging || !history || !after) return;
    const generation = timelineGeneration.current;
    setPaging(true);
    setActionError("");
    try {
      const page = await teamChatCall<TeamChatHistory>(deviceId, "team_chat_history", {
        teamId: team.id,
        after,
      });
      if (generation !== timelineGeneration.current) return;
      setHistory({
        ...history,
        messages: [...history.messages, ...page.messages],
        hasNewer: page.hasNewer,
      });
    } catch (reason) {
      if (generation === timelineGeneration.current)
        setActionError(
          connectionMessage(reason instanceof Error ? reason.message : String(reason)),
        );
    } finally {
      setPaging(false);
    }
  }
  function confirmRecall(messageId: string) {
    const title = localize("撤回消息", "Recall message");
    const body = localize(
      "撤回后，群成员将看到撤回提示。",
      "Team members will see a notice in place of this message.",
    );
    const submit = async () => {
      setRecalling(messageId);
      setActionError("");
      try {
        await teamChatCall(deviceId, "team_chat_recall", { teamId: team.id, messageId });
        setRecalled((ids) => [...ids, messageId]);
      } catch (reason) {
        setActionError(
          connectionMessage(reason instanceof Error ? reason.message : String(reason)),
        );
      } finally {
        setRecalling(undefined);
      }
    };
    if (Platform.OS === "web") {
      if (window.confirm(body)) void submit();
    } else {
      Alert.alert(title, body, [
        { text: localize("取消", "Cancel"), style: "cancel" },
        { text: localize("撤回", "Recall"), style: "destructive", onPress: () => void submit() },
      ]);
    }
  }

  async function send() {
    if (
      inFlight.current ||
      busy ||
      !connected ||
      !state ||
      error ||
      reply?.recalled ||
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
      showLatestMessages();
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

  const openTask = (id: string) => {
    Keyboard.dismiss();
    setTaskId(id);
  };
  const timeline = [
    ...messages,
    ...(history ? [] : pending.filter((item) => !messages.some(({ id }) => id === item.id))),
  ];
  const empty = !!state && !timeline.length && !(hasOlder ?? state.hasOlder) && !error;
  return (
    <>
      {!task && header}
      <View style={s.thread}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={[s.thread, task && s.hiddenThread]}
          pointerEvents={task ? "none" : "auto"}
          {...(Platform.OS === "web" && task ? { inert: true } : {})}
          aria-hidden={!!task || undefined}
          importantForAccessibility={task ? "no-hide-descendants" : undefined}
        >
          {!!location && (
            <View style={s.locationStatus} accessibilityLiveRegion="polite">
              {!locationError && <ActivityIndicator size="small" color={colors.accent} />}
              <Text style={[s.metaText(colors.secondary), s.locationText]}>
                {locationError || localize("正在定位群消息…", "Finding the team message…")}
              </Text>
              {!!locationError && (
                <>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => locateMessage(location.id)}
                    style={s.centerAction}
                  >
                    <Text style={{ color: colors.accent }}>{localize("重试", "Retry")}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={localize("关闭定位提示", "Dismiss message location notice")}
                    onPress={() => {
                      setLocation(undefined);
                      setLocationError("");
                    }}
                    style={s.dismissLocation}
                  >
                    <Ionicons name="close" size={16} color={colors.secondary} />
                  </Pressable>
                </>
              )}
            </View>
          )}
          <ScrollView
            ref={scroll}
            testID="mobile-team-chat-messages"
            style={s.thread}
            onLayout={({ nativeEvent: { layout } }) => {
              setAboveRoom(layout.height);
              setRoomWidth(layout.width);
              setViewportBottom(layout.y + layout.height);
              if (follow.current) scrollToLatest();
              else
                setAtBottom(content.current.height - layout.height - content.current.offset <= 2);
            }}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={32}
            onScroll={({ nativeEvent: event }) => {
              content.current.offset = event.contentOffset.y;
              setImageWindow(Math.max(0, Math.floor(event.contentOffset.y / 100) * 100));
              const atBottom =
                event.contentSize.height - event.layoutMeasurement.height - event.contentOffset.y <=
                2;
              follow.current = !history && !location && atBottom;
              setAtBottom(atBottom);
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
              else if (scrollRequest.current) revealMessage();
              else if (follow.current) scrollToLatest();
              else setAtBottom(height - aboveRoom - content.current.offset <= 2);
            }}
            contentContainerStyle={[s.messages, empty && s.emptyThread]}
          >
            {(history?.hasOlder ?? hasOlder ?? state?.hasOlder) && (
              <Pressable
                accessibilityRole="button"
                onPress={() => void loadOlder()}
                disabled={paging || !connected || (!!location && !locationError)}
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
            {empty && (
              <View style={s.empty}>
                <View aria-hidden style={[s.emptyIcon, { backgroundColor: colors.brandSoft }]}>
                  <Ionicons name="chatbubbles-outline" size={24} color={colors.accent} />
                </View>
                <Text accessibilityRole="header" style={[s.emptyTitle, { color: colors.text }]}>
                  {localize("还没有群消息", "No team messages yet")}
                </Text>
                {connected && (
                  <Pressable
                    style={s.centerAction}
                    accessibilityRole="button"
                    onPress={() => composer.current?.focus()}
                  >
                    <Text style={{ color: colors.accent }}>
                      {localize("写第一条消息", "Write the first message")}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}
            {timeline.map((message) => {
              const selfMessage = message.author === self && !message.agent;
              const quoted = messages.find(({ id }) => id === message.replyTo);
              const sent = "seq" in message;
              const pendingConfirmation = !sent && !message.error;
              const hasMention = message.mentions?.includes(self);
              const date = new Date(message.at);
              const dateText = (
                date.getFullYear() === currentYear ? dates.thisYear : dates.otherYear
              ).format(date);
              const author = authors.get(message.author);
              const topic = topics.get(message.id);
              const discussion =
                message.discussion ??
                (topic && {
                  taskId: topic.task.id,
                  taskTitle: topic.task.title,
                  title: topic.thread.title,
                  text: topic.thread.messages[0]?.text ?? "",
                });
              const status = topic && teamDiscussionStatus(topic.thread);
              const name =
                message.agent === "lumo"
                  ? localize("Lumo 管家", "Lumo Assistant")
                  : (author?.name ?? localize("已离队成员", "Former member"));
              const row = rowPositions.current.get(message.id);
              const nearViewport =
                visible &&
                foreground &&
                !task &&
                row !== undefined &&
                row.y + row.height >= imageWindow - 2 * aboveRoom &&
                row.y <= imageWindow + 2 * aboveRoom;
              const attachments = message.attachments ?? [];
              const shownTasks = new Set<string>();
              const body =
                !discussion &&
                message.text &&
                message.text.split(teamChatMentionPattern).map((piece, index) => {
                  const { id, label } = index % 2 ? readMentionShortcode(piece) : {};
                  if (!id || !label) return piece;
                  const taskId = id.startsWith("task:") ? id.slice(5) : "";
                  if (taskId && message.taskRefs?.includes(taskId) && tasksById.has(taskId)) {
                    shownTasks.add(taskId);
                    return (
                      <Text
                        key={index}
                        accessibilityRole="link"
                        style={{ color: colors.messageLink }}
                        onPress={() => openTask(taskId)}
                      >
                        {label}
                      </Text>
                    );
                  }
                  const reference = teamChatMessageReference(id);
                  if (
                    reference &&
                    message.messageRefs?.includes(reference) &&
                    (connected || messages.some(({ id }) => id === reference))
                  )
                    return (
                      <Text
                        key={index}
                        accessibilityRole="link"
                        style={{ color: colors.messageLink }}
                        onPress={() => locateMessage(reference)}
                      >
                        {label}
                      </Text>
                    );
                  return (
                    <Text key={index} style={{ color: colors.accent }}>
                      {id.startsWith("task:") || reference ? label : "@" + label}
                    </Text>
                  );
                });
              const linkedTasks = discussion
                ? []
                : Array.from(new Set(message.taskRefs)).flatMap((id) => {
                    const task = tasksById.get(id);
                    return task && !shownTasks.has(id) ? [task] : [];
                  });
              return (
                <View
                  key={message.id}
                  onLayout={({ nativeEvent }) => {
                    const { y, height } = nativeEvent.layout;
                    const previous = rowPositions.current.get(message.id);
                    if (previous?.y !== y || previous.height !== height) {
                      rowPositions.current.set(message.id, { y, height });
                      if (attachments.length) setAttachmentLayout((version) => version + 1);
                    }
                    if (scrollRequest.current === message.id) revealMessage();
                  }}
                  style={[s.message, selfMessage && s.ownMessage]}
                  testID={`mobile-team-message-${message.id}`}
                >
                  <TeamMemberAvatar
                    name={name}
                    avatar={message.agent === "lumo" ? undefined : author?.avatar}
                    size={28}
                  />
                  <View style={[s.messageBody, selfMessage && s.ownMessageBody]}>
                    <View style={[s.messageMeta, selfMessage && s.ownMessage]}>
                      <Text numberOfLines={1} style={[s.author, { color: colors.text }]}>
                        {name}
                      </Text>
                      <Text style={s.metaText(colors.muted)}>{dateText}</Text>
                      {message.agent === "member" && (
                        <Text style={s.metaText(colors.muted)}>{localize("智能体", "Agent")}</Text>
                      )}
                    </View>
                    <View
                      testID="mobile-team-message-bubble"
                      style={[
                        s.bubble,
                        selfMessage && s.ownBubble,
                        (attachments.length > 0 || linkedTasks.length > 0) &&
                          cardBubbleWidth > 0 && { width: cardBubbleWidth },
                        {
                          backgroundColor:
                            highlighted === message.id
                              ? colors.mintSoft
                              : selfMessage
                                ? colors.brandSoft
                                : colors.hover,
                        },
                      ]}
                    >
                      {discussion && (
                        <>
                          <Text style={s.metaText(colors.secondary)}>
                            {localize("讨论话题", "Discussion topic")}
                            {status &&
                              ` · ${status === "closed" ? localize("讨论结束", "Ended") : status === "paused" ? localize("暂停讨论", "Paused") : localize("讨论中", "In discussion")}`}
                          </Text>
                          <Text
                            selectable
                            style={[s.body, { color: colors.text, fontWeight: "600" }]}
                          >
                            {discussion.title}
                          </Text>
                          {!!discussion.text && (
                            <Text selectable style={[s.body, { color: colors.text }]}>
                              {discussion.text}
                            </Text>
                          )}
                          <Pressable
                            style={s.topicTask}
                            accessibilityRole="link"
                            onPress={() => openTask(discussion.taskId)}
                          >
                            <Ionicons
                              name="clipboard-outline"
                              size={14}
                              color={colors.messageLink}
                            />
                            <Text
                              style={[s.metaText(colors.messageLink), s.locationText]}
                              numberOfLines={2}
                            >
                              {discussion.taskTitle}
                            </Text>
                          </Pressable>
                        </>
                      )}
                      {!message.recalled && !!message.replyTo && (
                        <Pressable
                          accessibilityRole="button"
                          disabled={!quoted && !connected}
                          onPress={() => locateMessage(message.replyTo!)}
                          style={[s.quote, { borderColor: colors.inputBorder }]}
                        >
                          <Text numberOfLines={2} style={{ color: colors.secondary }}>
                            {quoted
                              ? (names.get(quoted.author) ?? "") +
                                " · " +
                                (quoted.recalled
                                  ? localize("消息已撤回", "Message recalled")
                                  : quoted.discussion?.title ||
                                    plainTeamChatText(quoted.text) ||
                                    localize("附件", "Attachment"))
                              : localize("引用了一条群消息", "Replied to a team message")}
                          </Text>
                        </Pressable>
                      )}
                      {!!body && (
                        <Text selectable style={[s.body, { color: colors.text }]}>
                          {body}
                        </Text>
                      )}
                      {message.recalled && (
                        <Text style={s.metaText(colors.secondary)}>
                          {localize("消息已撤回", "Message recalled")}
                        </Text>
                      )}
                      {linkedTasks.map((task) => (
                        <TeamChatTaskCard
                          key={task.id}
                          task={task}
                          assignee={authors.get(task.assignee)}
                          open={() => openTask(task.id)}
                        />
                      ))}
                      {attachments.map((file, index) => (
                        <TeamChatAttachment
                          key={index}
                          deviceId={deviceId}
                          teamId={team.id}
                          messageId={message.id}
                          index={index}
                          file={file}
                          confirmed={sent}
                          connected={connected}
                          nearViewport={nearViewport}
                          onDownloadError={setActionError}
                        />
                      ))}
                      {pendingConfirmation && (
                        <ActivityIndicator
                          size="small"
                          color={colors.secondary}
                          style={s.confirming}
                          accessibilityLabel={localize(
                            "等待团队节点确认",
                            "Waiting for team confirmation",
                          )}
                        />
                      )}
                    </View>
                    {sent ? (
                      <View style={s.messageMeta}>
                        {hasMention && (
                          <Text style={s.metaText(colors.accent)}>
                            {localize("提到了你", "Mentioned you")}
                          </Text>
                        )}
                        {!message.recalled && (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={localize("回复", "Reply")}
                            onPress={() =>
                              updateDraft({ ...draftRef.current, replyTo: message.id })
                            }
                            disabled={busy || (!!status && status !== "active")}
                            style={s.replyAction}
                          >
                            <Ionicons
                              name="arrow-undo-outline"
                              size={13}
                              color={colors.secondary}
                            />
                            <Text style={s.metaText(colors.secondary)}>
                              {localize("回复", "Reply")}
                            </Text>
                          </Pressable>
                        )}
                        {selfMessage && !discussion && !message.recalled && (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => confirmRecall(message.id)}
                            disabled={!!recalling || !connected || !!error}
                            style={s.replyAction}
                          >
                            <Ionicons
                              name="return-up-back-outline"
                              size={13}
                              color={colors.secondary}
                            />
                            <Text style={s.metaText(colors.secondary)}>
                              {localize("撤回", "Recall")}
                            </Text>
                          </Pressable>
                        )}
                      </View>
                    ) : message.error ? (
                      <Text accessibilityRole="alert" style={s.metaText(colors.danger)}>
                        {message.error}
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })}
            {history?.hasNewer && (
              <Pressable
                accessibilityRole="button"
                onPress={() => void loadNewer()}
                disabled={paging || !connected}
                style={s.centerAction}
              >
                <Text style={{ color: colors.accent }}>
                  {paging
                    ? localize("正在加载…", "Loading…")
                    : localize("加载后续消息", "Load later messages")}
                </Text>
              </Pressable>
            )}
          </ScrollView>
          {viewportBottom > 0 && (hasLaterMessages || (!atBottom && timeline.length > 0)) && (
            <ScrollLatestButton viewportBottom={viewportBottom} onPress={showLatestMessages} />
          )}
          {(!connected || error || actionError) && (
            <Text accessibilityLiveRegion="polite" style={[s.notice, { color: colors.danger }]}>
              {!connected
                ? localize("电脑未连接，重连后可继续群聊", "Reconnect to the computer to continue")
                : error || actionError}
            </Text>
          )}
          <TeamChatComposer
            inputRef={composer}
            draft={draft}
            update={updateDraft}
            reply={
              reply &&
              (names.get(reply.author) ?? "") +
                " · " +
                (reply.recalled
                  ? localize("消息已撤回", "Message recalled")
                  : plainTeamChatText(reply.text) || localize("附件", "Attachment"))
            }
            choices={choices}
            disabled={!connected || !!error || !state || busy}
            sendDisabled={reply?.recalled}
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
            <MemberTeamTasks
              key={task.id}
              deviceId={deviceId}
              connected={connected}
              visible={visible && foreground}
              deliveryAvailable={deliveryAvailable}
              version={taskVersion}
              pageInset={pageInset}
              chatTask={{ task, team, memberId: self, onBack: closeTask }}
              openDiscussion={(_, messageId) => {
                closeTask();
                locateMessage(messageId);
              }}
            />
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
    locationStatus: { flexDirection: "row", alignItems: "center", paddingVertical: 4, gap: 8 },
    dismissLocation: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    locationText: { flexShrink: 1, minWidth: 0 },
    topicTask: {
      minHeight: 32,
      alignSelf: "flex-start",
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    messages: { paddingTop: 10, paddingBottom: 6, gap: 8 },
    emptyThread: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
    empty: { alignItems: "center", gap: 8 },
    emptyIcon: {
      width: 52,
      height: 52,
      borderRadius: 14,
      alignItems: "center",
      justifyContent: "center",
    },
    emptyTitle: { fontSize: 17, fontWeight: "600" },
    message: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
    ownMessage: { flexDirection: "row-reverse" },
    messageBody: { flexShrink: 1, minWidth: 0, alignItems: "flex-start", gap: 4, maxWidth: "84%" },
    ownMessageBody: { alignItems: "flex-end" },
    messageMeta: {
      flexDirection: "row",
      alignItems: "baseline",
      flexWrap: "wrap",
      gap: 6,
      maxWidth: "100%",
    },
    author: { minWidth: 0, flexShrink: 1, fontSize: 14, fontWeight: "600" },
    bubble: {
      maxWidth: "100%",
      minWidth: 40,
      borderRadius: 14,
      borderTopLeftRadius: 5,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 6,
    },
    ownBubble: { borderTopLeftRadius: 14, borderTopRightRadius: 5 },
    taskCard: {
      flexDirection: "row",
      alignItems: "center",
      gap: 9,
      minHeight: 60,
      padding: 9,
      borderWidth: 1,
      borderRadius: 9,
    },
    taskCardIcon: {
      alignItems: "center",
      justifyContent: "center",
      width: 32,
      height: 32,
      borderRadius: 7,
    },
    taskCardContent: { flex: 1, minWidth: 0, gap: 4 },
    taskCardTitle: { fontSize: 14, fontWeight: "600", lineHeight: 19 },
    taskCardMeta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
    taskCardStage: { fontSize: 11, paddingHorizontal: 5, paddingVertical: 2, borderRadius: 4 },
    taskCardAssignee: { flexDirection: "row", alignItems: "center", maxWidth: "100%", gap: 4 },
    confirming: { alignSelf: "flex-end" },
    body: { fontSize: 16, lineHeight: 23 },
    replyAction: {
      minHeight: 44,
      minWidth: 48,
      flexDirection: "row",
      gap: 4,
      alignItems: "center",
      paddingHorizontal: 4,
    },
    quote: { paddingBottom: 4, borderBottomWidth: StyleSheet.hairlineWidth },
    centerAction: { minHeight: 44, alignItems: "center", justifyContent: "center" },
    notice: { fontSize: 13, lineHeight: 18, padding: 6 },
    taskOverlay: { zIndex: 5 },
  }),
  metaText: (color: string) => ({ color, fontSize: 12 }),
};
