import { sendTeamChat, teamCall, useTeamComputer } from "../lib/computer-teams";
import { Button, confirmAction } from "@lumo/ui";
import { createConversationScroll } from "@lumo/ui/conversation-scroll";
import {
  AtSign,
  ChevronDown,
  ChevronRight,
  Hash,
  ListTodo,
  Loader2,
  MessageSquare,
  MessagesSquare,
  Sparkles,
  Paperclip,
  Reply,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  teamDiscussionStatus,
  type CollaborationTask,
  type CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import { readMentionShortcode } from "@lumo/protocol/message-text";
import {
  applyTeamChatRecalls,
  teamChatDates,
  teamChatFileLimit,
  type TeamChatDraft,
  type TeamChatHistory,
  type TeamChatMessage,
  type TeamChatState,
} from "@lumo/protocol/team-chat";
import { errorText, uid } from "../lib/bridge";
import { lumoMention, LUMO_MENTION } from "../lib/lumo-guide";
import { t, useLocale } from "../lib/i18n";
import { PanelLoading } from "./PanelLoading";
import { TeamChatDetails, openChatTask } from "./TeamChatDetails";
import { TeamChatTaskCard } from "./TeamChatTaskCard";
import { TeamDiscussionCard, type ChatTopic } from "./TeamChatDiscussions";
import { TeamChatFile } from "./TeamChatFile";
import { TeamMemberAvatar } from "./TeamMemberProfile";
import { ComposerSendButton } from "./ComposerSurface";
import { ConversationLatestButton } from "./ConversationLatestButton";
import { ConversationWelcomeLayout } from "./ConversationWelcomeLayout";
import { RichEditor, type RichEditorHandle } from "./RichEditor";
import "./TeamChat.less";

type Draft = Omit<TeamChatDraft, "commandId">;
const emptyDraft: Draft = { text: "", mentions: [] };
const blank: TeamChatState = { messages: [], pending: [], unread: {} };

const mentionToken = /(\[@[ \t]+[^\]\r\n]+\])/g;

function referencedMessage(id: string) {
  return /^chat-message:(.*)$/.exec(id)?.[1] ?? /^chat-file:\d+:(.*)$/.exec(id)?.[1];
}

function UnreadBadge({ count }: { count: number }) {
  return (
    count > 0 && (
      <span className="badge team-chat-badge" aria-label={t("{0} 条未读", "{0} unread", count)}>
        {count > 99 ? "99+" : count}
      </span>
    )
  );
}

function plainChatText(text: string) {
  return text.replace(mentionToken, (token) => {
    const { id, label } = readMentionShortcode(token);
    return id && label ? (id.startsWith("task:") ? "" : "@") + label : token;
  });
}

export function TeamChatNavigation({
  teams,
  active,
  unread,
  select,
}: {
  teams: CollaborationTeam[];
  active?: string;
  unread: TeamChatState["unread"];
  select: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const count = teams.reduce((total, team) => total + (unread[team.id] ?? 0), 0);
  const DisclosureIcon = open ? ChevronDown : ChevronRight;
  return (
    <div className="team-chat-navigation">
      <Button
        className="sidebar-action team-chat-entry"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span className="sidebar-action-icon" aria-hidden="true">
          <MessagesSquare size={16} />
        </span>
        <span className="sidebar-action-label">{t("团队群聊", "Team chats")}</span>
        {!open && <UnreadBadge count={count} />}
        <DisclosureIcon size={14} aria-hidden="true" />
      </Button>
      <div id={id} hidden={!open}>
        {teams.map((team) => (
          <Button
            key={team.id}
            className="sidebar-action team-chat-entry"
            aria-current={active === team.id ? "page" : undefined}
            onClick={() => select(team.id)}
          >
            <span className="sidebar-action-icon" aria-hidden="true">
              <Hash size={13} />
            </span>
            <span className="sidebar-action-label">{team.name}</span>
            <UnreadBadge count={unread[team.id] ?? 0} />
          </Button>
        ))}
      </div>
    </div>
  );
}

export function useTeamChatUnread(enabled: boolean, deviceId?: string) {
  const [unread, setUnread] = useState<{ deviceId?: string; counts: TeamChatState["unread"] }>();
  useEffect(() => {
    if (!enabled) {
      setUnread(undefined);
      return;
    }
    let live = true;
    let busy = false;
    async function update() {
      if (busy) return;
      busy = true;
      try {
        const result = await teamCall<TeamChatState>(deviceId, "team_chat_state", {});
        if (live) setUnread({ deviceId, counts: result.unread });
      } catch {
        if (live) setUnread(undefined);
      } finally {
        busy = false;
      }
    }
    void update();
    const timer = window.setInterval(update, 2000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [enabled, deviceId]);
  return enabled && unread?.deviceId === deviceId ? (unread?.counts ?? blank.unread) : blank.unread;
}

export function TeamChat({
  team,
  self,
  tasks = [],
  draft,
  onDraft,
  details = false,
  detailsHidden = false,
  openDetails,
  closeDetails,
  initialMessageId,
}: {
  team: CollaborationTeam;
  self: string;
  tasks?: CollaborationTask[];
  draft?: Draft;
  onDraft: (draft: Draft) => void;
  details?: boolean;
  detailsHidden?: boolean;
  openDetails?: () => void;
  closeDetails?: () => void;
  initialMessageId?: string;
}) {
  const locale = useLocale();
  const deviceId = useTeamComputer();
  const [current, setCurrent] = useState<TeamChatState>();
  const [older, setOlder] = useState<TeamChatMessage[]>([]);
  const [hasOlder, setHasOlder] = useState<boolean>();
  const [historyWindow, setHistoryWindow] = useState<TeamChatHistory>();
  const [atBottom, setAtBottom] = useState(true);
  const historyGeneration = useRef(0);
  const [error, setError] = useState("");
  const [sendError, setSendError] = useState("");
  const [reply, setReply] = useState<TeamChatMessage>();
  const [sending, setSending] = useState(false);
  const [recalling, setRecalling] = useState<string>();
  const [recalled, setRecalled] = useState<string[]>([]);
  const [paging, setPaging] = useState(false);
  const [readingFiles, setReadingFiles] = useState(false);
  const [discussionRequest, setDiscussionRequest] = useState<{ messageId: string }>();
  const [jumpId, setJumpId] = useState(initialMessageId);
  const fileInput = useRef<HTMLInputElement>(null);
  const attachmentRead = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const scrollController = useRef<ReturnType<typeof createConversationScroll> | undefined>(
    undefined,
  );
  const editor = useRef<RichEditorHandle>(null);
  const stick = useRef(true);
  const prepend = useRef<number | undefined>(undefined);
  const sendInProgress = useRef(false);
  const lastSend = useRef<{ draft: Draft; id: string }>(undefined);
  const draftValue = draft ?? emptyDraft;
  const latestDraft = useRef(draftValue);
  latestDraft.current = draftValue;
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const topics = useMemo(
    () =>
      tasks
        .flatMap((task) =>
          task.threads.flatMap((thread): ChatTopic[] =>
            thread.chatMessageId ? [{ task, thread, messageId: thread.chatMessageId }] : [],
          ),
        )
        .sort((a, b) => (b.thread.messages[0]?.at ?? 0) - (a.thread.messages[0]?.at ?? 0)),
    [tasks],
  );
  const topicsByMessage = new Map(topics.map((topic) => [topic.messageId, topic]));
  const names = useMemo(
    () => new Map(team.members.map((person) => [person.id, person])),
    [team.members],
  );
  const mentions = useMemo(
    () =>
      team.members
        .filter((person) => person.id !== self && !person.accessDisabled)
        .map((person) => ({
          id: person.id,
          name: person.name,
          avatar: person.avatar ?? undefined,
        })),
    [team.members, self],
  );
  const room = current ?? blank;
  const messages = useMemo(
    () =>
      applyTeamChatRecalls(
        historyWindow?.messages ??
          Array.from(
            new Map([...older, ...room.messages].map((message) => [message.id, message])).values(),
          ).sort((a, b) => a.seq - b.seq),
        [...recalled, ...(room.recalledIds ?? [])],
      ),
    [historyWindow, room.messages, room.recalledIds, older, recalled],
  );
  const recallFrom = useRef<number | undefined>(undefined);
  recallFrom.current = messages[0]?.seq;
  const messagesById = useMemo(() => new Map(messages.map((item) => [item.id, item])), [messages]);
  const replyTarget =
    (draftValue.replyTo && messagesById.get(draftValue.replyTo)) ||
    (reply?.id === draftValue.replyTo ? reply : undefined);
  const replyThread = draftValue.replyTo
    ? topicsByMessage.get(draftValue.replyTo)?.thread
    : undefined;
  const replyTopicTitle = replyThread?.title ?? replyTarget?.discussion?.title;
  const replyUnavailable =
    !!replyTarget?.recalled || (!!replyThread && teamDiscussionStatus(replyThread) !== "active");
  const canSend = !replyUnavailable && !!(draftValue.text.trim() || draftValue.files?.length);
  const resources = [
    {
      ...lumoMention,
      name: t("Lumo 管家", "Lumo Assistant"),
      description: t("整理群聊并创建待办", "Summarize the chat and create tasks"),
    },
    ...tasks.map((task) => ({ id: "task:" + task.id, kind: "team-task", name: task.title })),
    ...messages
      .filter((message) => !message.recalled)
      .reverse()
      .flatMap((message) => [
        {
          id: "chat-message:" + message.id,
          kind: "team-message",
          name:
            plainChatText(message.text).trim().slice(0, 90) || t("附件消息", "Attachment message"),
          description: names.get(message.author)?.name,
        },
        ...(message.attachments ?? []).map((file, index) => ({
          id: "chat-file:" + index + ":" + message.id,
          kind: "team-file",
          name: file.name,
        })),
      ]),
    ...mentions.map((member) => ({
      id: "chat-agent:" + member.id,
      kind: "team-agent",
      name: t("{0}的智能体", "{0}'s agent", member.name),
      description: t("由对方开启代答", "Requires their opt-in"),
    })),
  ];
  const pending = historyWindow
    ? []
    : room.pending.filter((entry) => !messages.some(({ id }) => id === entry.id));
  const hasLaterMessages =
    !!historyWindow &&
    (historyWindow.hasNewer ||
      (room.messages.at(-1)?.seq ?? 0) > (messages.at(-1)?.seq ?? 0) ||
      room.pending.length > 0);
  const canLoadHistory = historyWindow?.hasOlder ?? hasOlder ?? room.hasOlder;
  const loading = !current && !error;
  const showEmpty = !!current && !error && !canLoadHistory && !messages.length && !pending.length;
  const seen = useRef(0);
  const latest = messages.at(-1)?.seq ?? 0;
  const read = () => {
    if (historyWindow || jumpId || !document.hasFocus() || !stick.current || latest <= seen.current)
      return;
    seen.current = latest;
    void teamCall(deviceId, "team_chat_read", { teamId: team.id, seq: latest }).catch(() => {
      seen.current = 0;
    });
  };

  useEffect(() => {
    let live = true;
    let busy = false;
    async function update() {
      if (busy) return;
      busy = true;
      try {
        const result = await teamCall<TeamChatState>(deviceId, "team_chat_state", {
          teamId: team.id,
          ...(recallFrom.current === undefined ? {} : { recallFrom: recallFrom.current }),
        });
        if (live) {
          setCurrent(result);
          setError("");
        }
      } catch (reason) {
        if (live) {
          setError(errorText(reason));
          if (!deviceId) {
            historyGeneration.current++;
            setCurrent(undefined);
            setOlder([]);
            setHasOlder(undefined);
            setHistoryWindow(undefined);
          }
        }
      } finally {
        busy = false;
      }
    }
    void update();
    const timer = window.setInterval(update, 1200);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [team.id, deviceId]);

  const ready = !!current;
  const jumpLoaded = !!jumpId && messages.some(({ id }) => id === jumpId);
  useEffect(() => setJumpId(initialMessageId), [initialMessageId]);
  useEffect(() => {
    if (!details) setDiscussionRequest(undefined);
  }, [details]);
  useLayoutEffect(() => {
    if (!scroll.current || !content.current || typeof ResizeObserver === "undefined") return;
    const viewport = scroll.current;
    const controller = createConversationScroll(viewport, content.current, {
      rowSelector: ".team-chat-message",
      initial: { follow: true, y: 0, height: 0 },
      onChange: ({ follow, height, y }) => {
        stick.current = follow;
        setAtBottom(height - viewport.clientHeight - y <= 2);
      },
    });
    scrollController.current = controller;
    return () => {
      scrollController.current = undefined;
      controller.destroy();
    };
  }, []);
  useEffect(() => {
    if (!jumpId || jumpLoaded || !ready) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const locate = async (attempt: number) => {
      try {
        const page = await teamCall<TeamChatHistory>(deviceId, "team_chat_history", {
          teamId: team.id,
          around: jumpId,
        });
        if (!live) return;
        if (page.messages.some(({ id }) => id === jumpId)) {
          historyGeneration.current++;
          setHistoryWindow(page);
          setSendError("");
        } else if (attempt < 3) {
          // The task receipt can arrive before the topic is visible in chat.
          retry = setTimeout(() => void locate(attempt + 1), 1100);
        } else {
          setSendError(t("群消息不可访问", "Message unavailable"));
          setJumpId(undefined);
        }
      } catch (reason) {
        if (live) {
          setSendError(errorText(reason));
          setJumpId(undefined);
        }
      }
    };
    void locate(1);
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [deviceId, team.id, jumpId, jumpLoaded, ready]);

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    if (scrollController.current) {
      scrollController.current.reconcile();
    } else if (prepend.current !== undefined) {
      node.scrollTop += node.scrollHeight - prepend.current;
      prepend.current = undefined;
    } else if (!historyWindow && stick.current && (messages.length || pending.length)) {
      node.scrollTop = node.scrollHeight;
    }
    if (jumpId && jumpLoaded) {
      stick.current = false;
      const target = document.getElementById("team-chat-message-" + jumpId);
      if (target && content.current?.contains(target)) {
        if (scrollController.current) scrollController.current.focus(target);
        else target.scrollIntoView({ block: "center" });
        target.focus({ preventScroll: true });
      }
      setJumpId(undefined);
    }
    if (!scrollController.current) {
      setAtBottom(node.scrollHeight - node.clientHeight - node.scrollTop <= 2);
    }
    read();
  });
  useEffect(() => {
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  });

  function showLatest() {
    historyGeneration.current++;
    setJumpId(undefined);
    setHistoryWindow(undefined);
    setAtBottom(true);
    stick.current = true;
    if (scrollController.current) scrollController.current.bottom();
    else if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }

  async function history(direction: "older" | "newer") {
    const cursor = direction === "older" ? messages[0]?.seq : historyWindow?.messages.at(-1)?.seq;
    if (!cursor || paging) return;
    const generation = historyGeneration.current;
    setPaging(true);
    try {
      setSendError("");
      if (direction === "newer") {
        const page = await teamCall<TeamChatHistory>(deviceId, "team_chat_history", {
          teamId: team.id,
          after: cursor,
        });
        if (generation !== historyGeneration.current || !historyWindow) return;
        setHistoryWindow({
          ...historyWindow,
          messages: [...historyWindow.messages, ...page.messages],
          hasNewer: page.hasNewer,
        });
      } else {
        const result = await teamCall<TeamChatState>(deviceId, "team_chat_state", {
          teamId: team.id,
          before: cursor,
        });
        if (generation !== historyGeneration.current) return;
        if (scrollController.current) scrollController.current.capture();
        else prepend.current = scroll.current?.scrollHeight;
        if (historyWindow) {
          setHistoryWindow({
            ...historyWindow,
            messages: [...result.messages, ...historyWindow.messages],
            hasOlder: !!result.hasOlder,
          });
        } else {
          setOlder((prior) => [...result.messages, ...prior]);
          setHasOlder(result.hasOlder);
        }
      }
    } catch (reason) {
      if (generation === historyGeneration.current) setSendError(errorText(reason));
    } finally {
      setPaging(false);
    }
  }

  async function addFiles(files: File[]) {
    if (!files.length || attachmentRead.current || sendInProgress.current) return;
    const existing = latestDraft.current.files ?? [];
    const size = existing.reduce(
      (total, file) => total + Math.floor((file.data.replace(/=+$/, "").length * 3) / 4),
      0,
    );
    if (
      existing.length + files.length > 4 ||
      size + files.reduce((sum, file) => sum + file.size, 0) > teamChatFileLimit ||
      files.some((file) => file.size === 0)
    ) {
      setSendError(
        t(
          "最多添加 4 个非空附件，总大小不超过 2 MiB",
          "Add up to 4 nonempty files, totaling up to 2 MiB",
        ),
      );
      return;
    }
    attachmentRead.current = true;
    setReadingFiles(true);
    setSendError("");
    try {
      const uploads = await Promise.all(
        files.map(
          (file) =>
            new Promise<{ name: string; data: string }>((resolve, reject) => {
              const reader = new FileReader();
              reader.onerror = () => reject(reader.error);
              reader.onload = () =>
                resolve({ name: file.name, data: String(reader.result).split(",", 2)[1] });
              reader.readAsDataURL(file);
            }),
        ),
      );
      const current = latestDraft.current;
      onDraft({ ...current, files: [...(current.files ?? []), ...uploads] });
    } catch (reason) {
      setSendError(errorText(reason));
    } finally {
      attachmentRead.current = false;
      setReadingFiles(false);
    }
  }

  async function send() {
    if (!canSend || attachmentRead.current || sendInProgress.current || error) return;
    sendInProgress.current = true;
    setSending(true);
    setSendError("");
    try {
      if (lastSend.current?.draft !== draftValue)
        lastSend.current = { draft: draftValue, id: uid() };
      await sendTeamChat(deviceId, team.id, { ...draftValue, commandId: lastSend.current.id });
      lastSend.current = undefined;
      onDraft(emptyDraft);
      setReply(undefined);
      showLatest();
    } catch (reason) {
      setSendError(errorText(reason));
    } finally {
      sendInProgress.current = false;
      setSending(false);
    }
  }

  function replyTo(message: TeamChatMessage) {
    setReply(message);
    const next = { ...latestDraft.current, replyTo: message.id };
    latestDraft.current = next;
    onDraft(next);
    editor.current?.focus();
  }

  async function recall(messageId: string) {
    if (recalling) return;
    setRecalling(messageId);
    try {
      if (
        !(await confirmAction(
          t(
            "撤回后，群成员将看到撤回提示。",
            "Team members will see a notice in place of this message.",
          ),
          {
            title: t("撤回消息", "Recall message"),
            confirmText: t("撤回", "Recall"),
            danger: true,
          },
        ))
      )
        return;
      setSendError("");
      await teamCall(deviceId, "team_chat_recall", { teamId: team.id, messageId });
      setRecalled((ids) => [...ids, messageId]);
    } catch (reason) {
      setSendError(errorText(reason));
    } finally {
      setRecalling(undefined);
    }
  }

  function locateMessage(id: string) {
    setSendError("");
    setJumpId(id);
  }

  const dates = useMemo(() => teamChatDates(locale), [locale]);
  const currentYear = new Date().getFullYear();
  return (
    <div className="team-chat-layout">
      <section className="team-chat conversation" aria-label={team.name}>
        <div
          className="conversation-scroll team-chat-scroll"
          ref={scroll}
          onScroll={(event) => {
            if (!scrollController.current) {
              const { scrollHeight, clientHeight, scrollTop } = event.currentTarget;
              const atBottom = scrollHeight - clientHeight - scrollTop <= 2;
              stick.current = atBottom;
              setAtBottom(atBottom);
            }
            read();
          }}
        >
          <div
            ref={content}
            className={`team-chat-messages${loading || showEmpty ? " is-empty" : ""}`}
          >
            {canLoadHistory && (
              <Button className="plain" onClick={() => void history("older")} disabled={paging}>
                {t("加载更早消息", "Load earlier messages")}
              </Button>
            )}
            {error && <p role="alert">{error}</p>}
            {loading && <PanelLoading label={t("正在读取群消息", "Loading team messages")} />}
            {showEmpty && (
              <ConversationWelcomeLayout
                className="team-chat-empty"
                interactiveMascot={false}
                title={t("还没有群消息", "No team messages yet")}
                description={
                  <>
                    {t(
                      "在这里同步进展、分享文件，用 @ 提及队友。",
                      "Share updates and files, or @mention a teammate.",
                    )}
                    <br />
                    {t(
                      "@Lumo 管家，请它总结讨论或创建团队任务。",
                      "Ask @Lumo Assistant to recap chats or create tasks.",
                    )}
                  </>
                }
              />
            )}
            {[...messages, ...pending].map((message) => {
              const person = names.get(message.author);
              const lumo = message.agent === "lumo";
              const name = lumo
                ? t("Lumo 管家", "Lumo Assistant")
                : (person?.name ?? t("已离队成员", "Former member"));
              const sentAt = new Date(message.at);
              const dateFormat =
                sentAt.getFullYear() === currentYear ? dates.thisYear : dates.otherYear;
              const awaitingConfirmation = !("seq" in message) && !message.error;
              const hasAttachments = !!message.attachments?.length;
              const original = message.replyTo ? messagesById.get(message.replyTo) : undefined;
              const own = message.author === self && !message.agent;
              const topic = topicsByMessage.get(message.id);
              const discussion =
                message.discussion ??
                (topic && {
                  taskId: topic.task.id,
                  taskTitle: topic.task.title,
                  title: topic.thread.title,
                  text: topic.thread.messages[0]?.text ?? "",
                });
              const status = topic && teamDiscussionStatus(topic.thread);
              const replyToDiscussion =
                discussion && "seq" in message && (!status || status === "active")
                  ? () => replyTo(message)
                  : undefined;
              const shownTasks = new Set<string>();
              const body = message.text.split(mentionToken).map((piece, index) => {
                if (index % 2 === 0) return piece;
                const { id, label } = readMentionShortcode(piece);
                if (!id || !label) return piece;
                if (id.startsWith("task:")) {
                  const taskId = id.slice(5);
                  const task = message.taskRefs?.includes(taskId) && tasksById.get(taskId);
                  if (!task) return label;
                  shownTasks.add(taskId);
                  return (
                    <Button
                      className="plain team-chat-inline-ref"
                      key={index}
                      onClick={() => openChatTask(team.id, taskId, deviceId)}
                    >
                      <ListTodo size={13} />
                      {task.title}
                    </Button>
                  );
                }
                const reference = referencedMessage(id);
                if (reference) {
                  return message.messageRefs?.includes(reference) ? (
                    <Button
                      className="plain team-chat-inline-ref"
                      key={index}
                      onClick={() => locateMessage(reference)}
                    >
                      {id.startsWith("chat-file:") ? (
                        <Paperclip size={13} />
                      ) : (
                        <MessageSquare size={13} />
                      )}
                      {label}
                    </Button>
                  ) : (
                    label
                  );
                }
                if (
                  (id === LUMO_MENTION && message.agentTarget === "lumo") ||
                  (id.startsWith("chat-agent:") && message.agentTarget === id.slice(11))
                ) {
                  return (
                    <span className="member-mention" key={index}>
                      @{label}
                    </span>
                  );
                }
                const member = names.get(id);
                return message.mentions.includes(id) ? (
                  <span className="member-mention" key={index}>
                    @{member?.name ?? label}
                  </span>
                ) : (
                  "@" + label
                );
              });
              const linkedTasks = discussion
                ? []
                : Array.from(new Set(message.taskRefs)).flatMap((id) => {
                    const task = tasksById.get(id);
                    return task && !shownTasks.has(id) ? [task] : [];
                  });
              return (
                <article
                  className="team-chat-message"
                  data-own={message.author === self && !lumo}
                  id={"team-chat-message-" + message.id}
                  key={message.id}
                  tabIndex={-1}
                >
                  <TeamMemberAvatar avatar={lumo ? undefined : person?.avatar} name={name} />
                  <div className="team-chat-message-meta">
                    <strong>{name}</strong>
                    <time dateTime={sentAt.toISOString()}>{dateFormat.format(sentAt)}</time>
                    {message.agent && (
                      <span className="badge team-chat-agent-tag">
                        <Sparkles size={11} />
                        {t("智能体", "Agent")}
                      </span>
                    )}
                    {message.mentions.includes(self) && (
                      <span>{t("提到了你", "Mentioned you")}</span>
                    )}
                  </div>
                  <div className="team-chat-message-body">
                    <div
                      className={`team-chat-bubble${hasAttachments ? " has-attachments" : ""}${awaitingConfirmation ? " is-pending" : ""}${discussion ? " has-discussion" : ""}${linkedTasks.length ? " has-task-cards" : ""}`}
                    >
                      {!message.recalled && message.replyTo && (
                        <Button
                          className="plain team-chat-quote"
                          title={t("定位原消息", "Jump to original message")}
                          onClick={() => locateMessage(message.replyTo!)}
                        >
                          <Reply size={13} aria-hidden="true" />
                          <span>
                            {original
                              ? `${names.get(original.author)?.name ?? t("已离队成员", "Former member")} · ${
                                  original.recalled
                                    ? t("消息已撤回", "Message recalled")
                                    : original.discussion?.title ||
                                      topicsByMessage.get(original.id)?.thread.title ||
                                      plainChatText(original.text) ||
                                      t("附件", "Attachment")
                                }`
                              : t("引用群消息", "Quoted message")}
                          </span>
                        </Button>
                      )}
                      {discussion ? (
                        <TeamDiscussionCard
                          discussion={discussion}
                          status={status}
                          reply={replyToDiscussion}
                          replyDisabled={sending}
                          openTask={
                            tasksById.has(discussion.taskId)
                              ? () => openChatTask(team.id, discussion.taskId, deviceId)
                              : undefined
                          }
                          openTopic={
                            topic && openDetails
                              ? () => {
                                  setDiscussionRequest({ messageId: message.id });
                                  openDetails();
                                }
                              : undefined
                          }
                        />
                      ) : (
                        (message.recalled || message.text) && (
                          <div
                            className={message.recalled ? "team-chat-recalled" : "team-chat-text"}
                          >
                            {message.recalled ? t("消息已撤回", "Message recalled") : body}
                          </div>
                        )
                      )}
                      {linkedTasks.length > 0 && (
                        <div className="team-chat-task-cards">
                          {linkedTasks.map((task) => (
                            <TeamChatTaskCard
                              key={task.id}
                              task={task}
                              assignee={names.get(task.assignee)}
                              open={() => openChatTask(team.id, task.id, deviceId)}
                            />
                          ))}
                        </div>
                      )}
                      {message.attachments?.map((entry, index) =>
                        "seq" in message ? (
                          <TeamChatFile
                            key={index}
                            teamId={team.id}
                            messageId={message.id}
                            file={index}
                            info={entry}
                          />
                        ) : (
                          <div key={index} className="team-chat-file-row">
                            <Paperclip size={14} aria-hidden="true" />
                            <span className="team-chat-pending-file-name" title={entry.name}>
                              {entry.name}
                            </span>
                          </div>
                        ),
                      )}
                      {awaitingConfirmation && (
                        <span
                          className="team-chat-confirming"
                          role="status"
                          aria-label={t("等待团队节点确认", "Waiting for the team host")}
                          title={t("等待团队节点确认", "Waiting for the team host")}
                        >
                          <Loader2 className="spin" size={14} aria-hidden="true" />
                        </span>
                      )}
                    </div>
                    {"seq" in message
                      ? !discussion &&
                        !message.recalled && (
                          <div className="team-chat-message-actions">
                            <Button
                              className="plain team-chat-reply"
                              disabled={sending}
                              onClick={() => replyTo(message)}
                            >
                              <Reply size={13} aria-hidden="true" />
                              {t("回复", "Reply")}
                            </Button>
                            {own && (
                              <Button
                                className="plain team-chat-reply"
                                disabled={!!recalling || !!error}
                                onClick={() => void recall(message.id)}
                              >
                                <Undo2 size={13} aria-hidden="true" />
                                {t("撤回", "Recall")}
                              </Button>
                            )}
                          </div>
                        )
                      : message.error && (
                          <span className="team-chat-send-error" role="alert">
                            {message.error}
                          </span>
                        )}
                  </div>
                </article>
              );
            })}
            {historyWindow?.hasNewer && (
              <Button className="plain" onClick={() => void history("newer")} disabled={paging}>
                {t("加载后续消息", "Load later messages")}
              </Button>
            )}
          </div>
        </div>
        <div className="composer-area">
          {(hasLaterMessages || (!atBottom && (messages.length > 0 || pending.length > 0))) && (
            <ConversationLatestButton onClick={showLatest} />
          )}
          <div className="composer-wrap">
            <div className="composer">
              {draftValue.replyTo && (
                <div className="team-chat-quote team-chat-compose-quote">
                  <span>
                    <Reply size={14} />{" "}
                    {replyTopicTitle
                      ? t("回复讨论 · {0}", "Reply to discussion · {0}", replyTopicTitle)
                      : replyTarget
                        ? t("回复 {0}", "Reply to {0}", names.get(replyTarget.author)?.name ?? "") +
                          " · " +
                          (replyTarget.recalled
                            ? t("消息已撤回", "Message recalled")
                            : plainChatText(replyTarget.text) || t("附件", "Attachment"))
                        : t("回复群消息", "Reply to a message")}
                  </span>
                  <Button
                    className="icon-button"
                    aria-label={t("取消回复", "Remove reply")}
                    onClick={() => {
                      setReply(undefined);
                      onDraft({ ...draftValue, replyTo: undefined });
                    }}
                  >
                    <X size={14} />
                  </Button>
                </div>
              )}
              <RichEditor
                ref={editor}
                value={draftValue.text}
                label={t("群聊消息", "Team message")}
                placeholder={
                  sending
                    ? t("正在提交群消息…", "Submitting message…")
                    : t("发送群消息，输入 @ 提及成员", "Send a message, type @ to mention a member")
                }
                members={mentions}
                renderMember={(member) => <TeamMemberAvatar {...member} />}
                resources={resources}
                suggestionClassName="team-chat-mentions"
                preferSuggestionsAbove
                onFiles={(files) => void addFiles(files)}
                disabled={sending}
                formatting={false}
                escapeMentions
                submitOnEnter
                onChange={(text, ids) => {
                  const taskRefs = ids
                    .filter((id) => id.startsWith("task:"))
                    .map((id) => id.slice(5));
                  onDraft({
                    ...latestDraft.current,
                    text,
                    mentions: ids.filter((id) => names.has(id)),
                    taskRefs,
                    messageRefs: [
                      ...new Set(ids.map(referencedMessage).filter((id) => id !== undefined)),
                    ],
                    agentTarget: ids.includes(LUMO_MENTION)
                      ? "lumo"
                      : ids.find((id) => id.startsWith("chat-agent:"))?.slice(11),
                  });
                }}
                onSubmit={() => void send()}
              />
              {!!draftValue.files?.length && (
                <div className="team-chat-draft-files">
                  {draftValue.files.map(({ name }, index) => (
                    <span className="badge" key={index}>
                      <Paperclip size={12} />
                      {name}
                      <Button
                        className="plain"
                        disabled={sending}
                        aria-label={t("移除 {0}", "Remove {0}", name)}
                        onClick={() => {
                          onDraft({
                            ...draftValue,
                            files: draftValue.files?.filter((_, position) => position !== index),
                          });
                        }}
                      >
                        <X size={13} />
                      </Button>
                    </span>
                  ))}
                </div>
              )}
              <div className="composer-bottom">
                <input
                  type="file"
                  multiple
                  hidden
                  ref={fileInput}
                  onChange={(event) => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    event.currentTarget.value = "";
                    void addFiles(files);
                  }}
                />
                <Button
                  className="icon-button"
                  disabled={sending}
                  aria-label={t("提及或引用", "Mention or reference")}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => editor.current?.insertText(draftValue.text.trim() ? " @" : "@")}
                >
                  <AtSign size={16} />
                </Button>
                <Button
                  className="icon-button"
                  disabled={sending || readingFiles}
                  aria-label={t("添加文件或图片", "Add file or image")}
                  title={t("最多 4 个附件，总计 2 MiB", "Up to 4 files, 2 MiB total")}
                  onClick={() => fileInput.current?.click()}
                >
                  <Paperclip size={16} />
                </Button>
                {replyUnavailable ? (
                  <span role="status">
                    {replyTarget?.recalled
                      ? t("原消息已撤回", "The original message was recalled")
                      : t("此讨论暂不可回复", "This discussion is not accepting replies")}
                  </span>
                ) : (
                  sendError && <span role="alert">{sendError}</span>
                )}
                <span className="composer-spacer" />
                <ComposerSendButton
                  title={t("发送消息", "Send message")}
                  aria-label={t("发送消息", "Send message")}
                  onClick={() => void send()}
                  disabled={sending || readingFiles || !!error || !canSend}
                />
              </div>
            </div>
          </div>
        </div>
      </section>
      {details && (
        <TeamChatDetails
          team={team}
          tasks={tasks}
          self={self}
          topics={topics}
          pending={pending}
          recalled={recalled}
          recalling={recalling}
          recall={recall}
          requested={discussionRequest}
          hidden={detailsHidden}
          jump={(id) => {
            closeDetails?.();
            setJumpId(id);
          }}
          close={() => closeDetails?.()}
        />
      )}
    </div>
  );
}
