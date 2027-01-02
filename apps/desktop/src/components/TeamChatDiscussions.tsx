import { ArrowLeft, ArrowUpRight, ListTodo, MessageSquare, Reply, Undo2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Empty, MessageFeedback } from "@lumo/ui";
import { createConversationScroll } from "@lumo/ui/conversation-scroll";
import {
  teamDiscussionStatus,
  type CollaborationTask,
  type CollaborationTeam,
  type CollaborationThread,
  type TeamDiscussionStatus,
} from "@lumo/protocol/team-collaboration";
import { readMentionShortcode } from "@lumo/protocol/message-text";
import {
  applyTeamChatRecalls,
  teamChatMentionPattern,
  teamChatTextLimit,
  type TeamChatDiscussion,
  type TeamChatDiscussionReplies,
  type TeamChatMessage,
  type TeamChatPending,
  type TeamChatUpload,
} from "@lumo/protocol/team-chat";
import { sendTeamChat, teamCall, useTeamComputer } from "../lib/computer-teams";
import { errorText, uid } from "../lib/bridge";
import { t, useLocale } from "../lib/i18n";
import { Select } from "./Select";
import { TeamChatFile } from "./TeamChatFile";
import { emptyTeamCommentDraft, TeamCommentComposer } from "./TeamCommentComposer";
import { TeamMemberAvatar } from "./TeamMemberProfile";
import { Field, read, useTeamAction } from "./TeamCollaborationForm";

export type ChatTopic = {
  task: CollaborationTask;
  thread: CollaborationThread;
  messageId: string;
};

export function discussionLabel(status: TeamDiscussionStatus) {
  if (status === "closed") return t("讨论结束", "Ended");
  if (status === "paused") return t("暂停讨论", "Paused");
  return t("讨论中", "In discussion");
}

export function DiscussionBadge({ status }: { status: TeamDiscussionStatus }) {
  return (
    <span className="team-discussion-status" data-status={status}>
      {discussionLabel(status)}
    </span>
  );
}

export function TeamDiscussionCard({
  discussion,
  status,
  openTask,
  openTopic,
  reply,
  replyDisabled,
}: {
  discussion: TeamChatDiscussion;
  status?: TeamDiscussionStatus;
  openTask?: () => void;
  openTopic?: () => void;
  reply?: () => void;
  replyDisabled?: boolean;
}) {
  return (
    <section className="team-discussion-card" aria-label={t("讨论话题", "Discussion topic")}>
      <header>
        <span>
          <MessageSquare size={14} aria-hidden="true" />
          {t("讨论话题", "Discussion topic")}
        </span>
        {status && <DiscussionBadge status={status} />}
      </header>
      <strong>{discussion.title}</strong>
      {discussion.text && <p>{discussion.text}</p>}
      <footer>
        {openTask ? (
          <Button
            className="plain team-discussion-task-link"
            onClick={openTask}
            title={discussion.taskTitle}
            aria-label={t("查看任务：{0}", "Open task: {0}", discussion.taskTitle)}
          >
            <ListTodo size={14} aria-hidden="true" />
            <span>{discussion.taskTitle}</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </Button>
        ) : (
          <span className="muted">{discussion.taskTitle}</span>
        )}
        {(openTopic || reply) && (
          <div className="team-discussion-card-actions">
            {openTopic && (
              <Button className="plain" onClick={openTopic}>
                {t("查看讨论", "View discussion")}
              </Button>
            )}
            {reply && (
              <Button className="secondary" onClick={reply} disabled={replyDisabled}>
                <Reply size={14} aria-hidden="true" />
                {t("回复讨论", "Reply to discussion")}
              </Button>
            )}
          </div>
        )}
      </footer>
    </section>
  );
}

export function TeamChatDiscussions({
  team,
  self,
  topics,
  selected,
  select,
  pending,
  recalled,
  recalling,
  recall,
  openTask,
  jump,
}: {
  team: CollaborationTeam;
  self: string;
  topics: ChatTopic[];
  selected?: string;
  select: (id?: string) => void;
  pending: TeamChatPending[];
  recalled: string[];
  recalling?: string;
  recall: (id: string) => Promise<void>;
  openTask: (id: string) => void;
  jump: (id: string) => void;
}) {
  const deviceId = useTeamComputer();
  const [status, setStatus] = useState<TeamDiscussionStatus | "all">("all");
  const [visible, setVisible] = useState<string[]>();
  const [error, setError] = useState("");
  const topic = topics.find(({ messageId }) => messageId === selected);
  useEffect(() => {
    let live = true;
    let reading = false;
    async function load() {
      if (reading) return;
      reading = true;
      try {
        const result = await teamCall<{ messageIds: string[] }>(deviceId, "team_chat_topics", {
          teamId: team.id,
        });
        if (live) {
          setVisible(result.messageIds);
          setError("");
        }
      } catch (reason) {
        if (live) setError(errorText(reason));
      } finally {
        reading = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 2200);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [deviceId, team.id]);
  const choices = ["active", "paused", "closed"] as const;
  const matching = topics.filter(
    ({ thread, messageId }) =>
      visible?.includes(messageId) && (status === "all" || teamDiscussionStatus(thread) === status),
  );
  if (selected) {
    if (topic && visible?.includes(selected)) {
      return (
        <DiscussionDetail
          key={selected}
          team={team}
          self={self}
          topic={topic}
          pending={pending}
          recalled={recalled}
          recalling={recalling}
          recall={recall}
          back={() => select()}
          openTask={() => openTask(topic.task.id)}
          jump={() => jump(topic.messageId)}
        />
      );
    }
    return (
      <>
        <Button className="plain team-discussion-back" onClick={() => select()}>
          <ArrowLeft size={15} aria-hidden="true" />
          {t("全部话题", "All topics")}
        </Button>
        <p className="muted" role={error ? "alert" : "status"}>
          {error ||
            (visible
              ? t("话题不可访问", "Topic unavailable")
              : t("正在读取话题…", "Loading topic…"))}
        </p>
      </>
    );
  }
  return (
    <>
      <Select
        label={t("筛选讨论状态", "Filter discussions by status")}
        value={status}
        options={[
          { value: "all", label: t("全部状态", "All statuses") },
          ...choices.map((value) => ({ value, label: discussionLabel(value) })),
        ]}
        onValueChange={(value) => setStatus(value as typeof status)}
      />
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {!error && !visible && (
        <p className="muted team-chat-detail-loading" role="status">
          {t("正在读取话题…", "Loading topics…")}
        </p>
      )}
      {!error && visible && !matching.length && (
        <Empty
          className="team-chat-detail-empty"
          size="compact"
          role="status"
          image={<MessageSquare />}
          title={
            visible.length
              ? t("暂无符合条件的讨论", "No matching discussions")
              : t("暂无群聊讨论", "No group discussions yet")
          }
          description={
            visible.length
              ? t("试试切换讨论状态。", "Try a different discussion status.")
              : t(
                  "从任务详情发起讨论后，话题会显示在这里。",
                  "Start a discussion from a task to see it here.",
                )
          }
        />
      )}
      {matching.length > 0 && (
        <div className="team-discussion-index">
          {matching.map(({ messageId, thread, task }) => (
            <Button
              className="plain team-discussion-index-item"
              key={messageId}
              onClick={() => select(messageId)}
            >
              <strong>{thread.title}</strong>
              <DiscussionBadge status={teamDiscussionStatus(thread)} />
              <small title={task.title}>{task.title}</small>
            </Button>
          ))}
        </div>
      )}
    </>
  );
}

function DiscussionDetail({
  team,
  self,
  topic,
  pending,
  recalled,
  recalling,
  recall,
  back,
  openTask,
  jump,
}: {
  team: CollaborationTeam;
  self: string;
  topic: ChatTopic;
  pending: TeamChatPending[];
  recalled: string[];
  recalling?: string;
  recall: (id: string) => Promise<void>;
  back: () => void;
  openTask: () => void;
  jump: () => void;
}) {
  const { task, thread, messageId } = topic;
  const locale = useLocale();
  const deviceId = useTeamComputer();
  const { busy, error, submit } = useTeamAction();
  const [latest, setLatest] = useState<TeamChatDiscussionReplies>();
  const [older, setOlder] = useState<TeamChatMessage[]>([]);
  const [canLoadOlder, setCanLoadOlder] = useState<boolean>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState(emptyTeamCommentDraft);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [closing, setClosing] = useState(false);
  const sendInProgress = useRef(false);
  const lastSend = useRef<{ id: string; body: string }>(undefined);
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const scrollController = useRef<ReturnType<typeof createConversationScroll>>(undefined);
  const [sentId, setSentId] = useState<string>();
  const posting = thread.messages[0];
  const status = teamDiscussionStatus(thread);
  const role = team.members.find(({ id }) => id === self)?.role;
  const canManage = posting?.author === self || role === "owner" || role === "admin";
  const replies = applyTeamChatRecalls(
    [
      ...new Map(
        [...older, ...(latest?.messages ?? [])].map((message) => [message.id, message]),
      ).values(),
    ].sort((a, b) => a.seq - b.seq),
    [...recalled, ...(latest?.recalledIds ?? [])],
  );
  const recallFrom = useRef<number | undefined>(undefined);
  recallFrom.current = replies[0]?.seq;
  const queued = pending.filter(
    (message) => message.replyTo === messageId && !replies.some((reply) => reply.id === message.id),
  );
  const sent = !!sentId && [...replies, ...queued].some(({ id }) => id === sentId);
  useLayoutEffect(() => {
    if (!scroll.current || !content.current || typeof ResizeObserver === "undefined") return;
    const controller = createConversationScroll(scroll.current, content.current, {
      rowSelector: ".team-discussion-reply",
      initial: { follow: false, y: 0, height: 0 },
    });
    scrollController.current = controller;
    return () => {
      scrollController.current = undefined;
      controller.destroy();
    };
  }, []);
  useEffect(() => {
    if (!sent) return;
    scrollController.current?.bottom();
    setSentId(undefined);
  }, [sent]);
  useEffect(() => {
    let live = true;
    let reading = false;
    async function load() {
      if (reading) return;
      reading = true;
      try {
        const result = await teamCall<TeamChatDiscussionReplies>(deviceId, "team_chat_topics", {
          teamId: team.id,
          discussionId: messageId,
          ...(recallFrom.current === undefined ? {} : { recallFrom: recallFrom.current }),
        });
        if (live) {
          setLatest(result);
          setLoadError("");
        }
      } catch (reason) {
        if (live) setLoadError(errorText(reason));
      } finally {
        reading = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 1500);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [deviceId, team.id, messageId]);

  async function loadOlder() {
    if (loadingOlder || !replies.length) return;
    setLoadingOlder(true);
    try {
      const result = await teamCall<TeamChatDiscussionReplies>(deviceId, "team_chat_topics", {
        teamId: team.id,
        discussionId: messageId,
        before: replies[0].seq,
      });
      setOlder((previous) => [
        ...new Map(
          [...previous, ...replies, ...result.messages].map((message) => [message.id, message]),
        ).values(),
      ]);
      setCanLoadOlder(result.hasOlder);
    } catch (reason) {
      setLoadError(errorText(reason));
    } finally {
      setLoadingOlder(false);
    }
  }

  function change(next: TeamDiscussionStatus) {
    void submit({
      action: "discussion-status",
      taskId: task.id,
      revision: task.revision,
      threadId: thread.id,
      status: next,
    });
  }

  async function send(text: string, files: TeamChatUpload[]) {
    if (sendInProgress.current || status !== "active") return;
    sendInProgress.current = true;
    setSending(true);
    setSendError("");
    const input = { text, mentions: [], replyTo: messageId, ...(files.length ? { files } : {}) };
    const body = JSON.stringify(input);
    if (lastSend.current?.body !== body) lastSend.current = { id: uid(), body };
    const commandId = lastSend.current.id;
    try {
      await sendTeamChat(deviceId, team.id, { ...input, commandId });
      lastSend.current = undefined;
      setDraft(emptyTeamCommentDraft);
      setSentId(commandId);
    } catch (reason) {
      setSendError(errorText(reason));
    } finally {
      sendInProgress.current = false;
      setSending(false);
    }
  }

  function entry(message: TeamChatMessage | TeamChatPending) {
    const member = team.members.find(({ id }) => id === message.author);
    const name = member?.name ?? t("已离队成员", "Former member");
    const body = message.text
      .split(teamChatMentionPattern)
      .map((piece, index) => (index % 2 ? (readMentionShortcode(piece).label ?? piece) : piece))
      .join("");
    return (
      <li
        key={message.id}
        id={`team-discussion-reply-${message.id}`}
        className="team-discussion-reply"
      >
        <TeamMemberAvatar name={name} avatar={member?.avatar} />
        <div>
          <div className="team-discussion-reply-meta">
            <strong>{name}</strong>
            <time>
              {new Date(message.at).toLocaleString(locale, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          </div>
          {body && <p>{body}</p>}
          {message.recalled && (
            <p className="team-chat-recalled">{t("消息已撤回", "Message recalled")}</p>
          )}
          {"seq" in message ? (
            message.attachments?.map((info, file) => (
              <TeamChatFile
                key={file}
                teamId={team.id}
                messageId={message.id}
                info={info}
                file={file}
              />
            ))
          ) : (
            <small className="muted">
              {message.error || t("等待团队节点确认", "Waiting for the team host")}
            </small>
          )}
          {"seq" in message && message.author === self && !message.agent && !message.recalled && (
            <Button
              className="plain team-chat-reply"
              disabled={!!recalling || !!loadError}
              onClick={() => void recall(message.id)}
            >
              <Undo2 size={13} aria-hidden="true" />
              {t("撤回", "Recall")}
            </Button>
          )}
        </div>
      </li>
    );
  }

  return (
    <section className="team-discussion-detail" aria-label={thread.title}>
      <div className="team-discussion-detail-scroll" ref={scroll}>
        <div className="team-discussion-detail-content" ref={content}>
          <Button className="plain team-discussion-back" onClick={back}>
            <ArrowLeft size={15} aria-hidden="true" />
            {t("全部话题", "All topics")}
          </Button>
          <TeamDiscussionCard
            discussion={{
              title: thread.title,
              text: posting?.text ?? "",
              taskId: task.id,
              taskTitle: task.title,
            }}
            status={status}
            openTask={openTask}
          />
          <div className="team-discussion-actions">
            <Button className="plain" onClick={jump}>
              {t("在群聊中查看", "Show in chat")}
            </Button>
            {canManage && status !== "closed" && !closing && (
              <>
                <Button
                  className="secondary"
                  disabled={busy}
                  onClick={() => change(status === "active" ? "paused" : "active")}
                >
                  {status === "active" ? t("暂停讨论", "Pause") : t("恢复讨论", "Resume")}
                </Button>
                <Button className="secondary" disabled={busy} onClick={() => setClosing(true)}>
                  {t("结束讨论", "End discussion")}
                </Button>
              </>
            )}
          </div>
          {closing && canManage && status !== "closed" && (
            <form
              className="team-discussion-conclusion team-discussion-conclusion-form"
              onSubmit={(event) => {
                event.preventDefault();
                const text = read(event.currentTarget)("conclusion");
                const target = { taskId: task.id, revision: task.revision, threadId: thread.id };
                void submit(
                  text
                    ? { ...target, action: "resolve", text }
                    : { ...target, action: "discussion-status", status: "closed" },
                  () => setClosing(false),
                );
              }}
            >
              <Field
                name="conclusion"
                label={t("讨论结论（可选）", "Discussion conclusion (optional)")}
                placeholder={t(
                  "记录需要带入任务执行的结论…",
                  "Record the conclusion to use when running the task…",
                )}
                multiline
                max={8000}
                required={false}
              />
              <div className="team-discussion-actions">
                <Button
                  className="secondary"
                  type="button"
                  disabled={busy}
                  onClick={() => setClosing(false)}
                >
                  {t("取消", "Cancel")}
                </Button>
                <Button className="primary" type="submit" loading={busy}>
                  {t("确认结束", "Confirm end")}
                </Button>
              </div>
            </form>
          )}
          <MessageFeedback>{error}</MessageFeedback>
          {thread.conclusion && (
            <div className="team-discussion-conclusion">
              <strong>{t("讨论结论", "Discussion conclusion")}</strong>
              <p>{thread.conclusion}</p>
            </div>
          )}
          <h3>{t("讨论回复", "Discussion replies")}</h3>
          {(canLoadOlder ?? latest?.hasOlder) && (
            <Button className="plain" loading={loadingOlder} onClick={() => void loadOlder()}>
              {t("查看更早的回复", "View older replies")}
            </Button>
          )}
          {loadError && <p role="alert">{loadError}</p>}
          <ol className="team-discussion-replies">
            {replies.map(entry)}
            {queued.map(entry)}
          </ol>
          {latest && !loadError && !replies.length && !queued.length && (
            <p className="muted">{t("暂无回复", "No replies yet")}</p>
          )}
        </div>
      </div>
      {status === "active" && (
        <div className="team-discussion-reply-dock">
          <MessageFeedback>{sendError}</MessageFeedback>
          <TeamCommentComposer
            draft={draft}
            onDraft={setDraft}
            onSend={send}
            label={t("回复此话题", "Reply to this topic")}
            placeholder={t("回复此话题…", "Reply to this topic…")}
            sendLabel={t("发送回复", "Post reply")}
            maxLength={teamChatTextLimit}
            busy={sending}
            allowFiles
          />
        </div>
      )}
    </section>
  );
}
