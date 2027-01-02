import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import {
  Activity,
  ChevronRight,
  ListChecks,
  MessageSquare,
  MoreHorizontal,
  ShieldAlert,
} from "lucide-react";
import {
  collaborationRoot,
  teamDiscussionStatus,
  type CollaborationStage,
  type CollaborationState,
  type CollaborationThread,
  type CollaborationTask,
  type CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import { taskInboxStage, type TaskInboxItem } from "@lumo/protocol/task-inbox";
import { sendTeamChat, teamCall, useTeamComputer } from "../lib/computer-teams";
import { errorText, uid } from "../lib/bridge";
import type {
  TeamChatDiscussionReplies,
  TeamChatMessage,
  TeamChatUpload,
} from "@lumo/protocol/team-chat";
import { t } from "../lib/i18n";
import {
  canChangeTeamTaskGroup,
  collaborationStageName,
  openTeamChat,
  teamTaskGroup,
  teamTaskGroupFields,
  teamTaskGroupLabel,
  teamTaskGroups,
  teamsWithAccess,
  type TeamCommand,
} from "../lib/team-collaboration";
import { taskAssignmentRunning, teamDeliveryBlockers } from "../lib/team-task-inbox";
import { Field, Options, read, useTeamAction } from "./TeamCollaborationForm";
import { Modal } from "./Modal";
import { Menu } from "./Select";
import { TeamTaskContext } from "./TeamTaskContext";
import { TeamTaskComments } from "./TeamTaskComments";
import { emptyTeamCommentDraft, TeamCommentComposer } from "./TeamCommentComposer";
import { canBlockTaskDiscussion, TeamTaskDiscussionButton } from "./TeamTaskDiscussion";
import { DiscussionBadge } from "./TeamChatDiscussions";
import { TeamDeliveryCard, TeamTaskDeliveryDialog } from "./TeamDelivery";
import { TeamTaskStatus, TeamTaskTree, teamTaskForest } from "./TeamTaskFlow";
import { TeamMemberAvatar } from "./TeamMemberProfile";
import {
  teamAssignmentMenu,
  TeamTaskAssignmentDialog,
  TeamTaskAssignmentMenu,
  type AssignmentAction,
} from "./TeamTaskAssignment";
import "./TeamCollaboration.less";

type OnTask = (id: string) => void;
const groupOptions = (values: string[]) => [
  { value: "", label: teamTaskGroupLabel("") },
  ...values.map((value) => ({ value, label: value })),
];
const named = (team: CollaborationTeam, id: string) =>
  team.members.find((member) => member.id === id)?.name ||
  (id ? t("原团队成员", "Former member") : t("未分派", "Unassigned"));

export function TeamTaskForm({
  snapshot,
  parent,
  local,
  fixedTeamId,
  inCreateDialog,
  onClose,
  onTask,
}: {
  snapshot: CollaborationState;
  parent?: CollaborationTask;
  local?: TaskInboxItem;
  fixedTeamId?: string;
  inCreateDialog?: {
    title: string;
    instruction: string;
    onChange: (field: "title" | "instruction", value: string) => void;
    onBusyChange: (busy: boolean) => void;
  };
  onClose: () => void;
  onTask: OnTask;
}) {
  const availableTeams = teamsWithAccess(snapshot);
  const [teamId, setTeamId] = useState(
    parent?.teamId || fixedTeamId || availableTeams[0]?.id || "",
  );
  const team = availableTeams.find((team) => team.id === teamId);
  const [assignee, setAssignee] = useState(snapshot.memberId);
  const running = !!local && taskAssignmentRunning(local);
  const { error, busy, submit } = useTeamAction();
  const label = parent
    ? t("拆分子任务", "Split into subtask")
    : local
      ? t("分派任务", "Assign task")
      : t("新建团队任务", "New team task");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!team || busy) return;
    const value = read(event.currentTarget);
    inCreateDialog?.onBusyChange(true);
    try {
      await submit(
        {
          action: "create-task",
          teamId,
          parentId: parent?.id,
          title: value("title"),
          instruction: value("instruction"),
          assignee: value("assignee"),
          ...teamTaskGroupFields(team, value("group")),
        },
        ({ result }) => {
          onClose();
          if (result.taskId) onTask(result.taskId);
        },
        local?.id,
      );
    } finally {
      inCreateDialog?.onBusyChange(false);
    }
  }
  const objective = (
    <>
      <Field
        name="title"
        label={t("任务名称", "Task name")}
        initial={inCreateDialog?.title ?? local?.title}
        onChange={inCreateDialog && ((value) => inCreateDialog.onChange("title", value))}
        placeholder={t("需要完成什么？", "What needs to be done?")}
      />
      <Field
        name="instruction"
        label={t("任务说明", "Task instructions")}
        initial={inCreateDialog?.instruction ?? local?.instruction}
        onChange={inCreateDialog && ((value) => inCreateDialog.onChange("instruction", value))}
        placeholder={t(
          "描述目标、范围和验收要求…",
          "Describe the goal, scope and acceptance criteria…",
        )}
        multiline
        max={16000}
      />
    </>
  );
  const form = (
    <form onSubmit={save}>
      {local ? (
        <>
          <h3 className="team-assignment-title">{local.title}</h3>
          <details
            className="team-assignment-content"
            open={!local.title.trim() || !local.instruction.trim()}
            onInvalidCapture={(event) => {
              event.currentTarget.open = true;
            }}
          >
            <summary>{t("共享内容", "Shared content")}</summary>
            <small className="team-collaboration-muted">
              {t(
                "团队可见任务名称和阶段，任务说明仅对参与人可见。",
                "The team sees the title and stage. Only participants see the instructions.",
              )}
            </small>
            {objective}
          </details>
        </>
      ) : (
        objective
      )}
      {!parent && !fixedTeamId && availableTeams.length > 1 && (
        <Options
          name="team"
          label={t("团队", "Team")}
          options={availableTeams.map((team) => ({ value: team.id, label: team.name }))}
          initial={teamId}
          onChange={(id) => {
            setTeamId(id);
            setAssignee(snapshot.memberId);
          }}
        />
      )}
      {running && (
        <p className="team-collaboration-muted">
          {t(
            "当前执行结束后，即可分派给其他成员。",
            "Assign to another member once the current run ends.",
          )}
        </p>
      )}
      {team && (
        <div className="team-collaboration-fields" key={team.id}>
          <Options
            name="assignee"
            label={t("执行人", "Assignee")}
            options={team.members
              .filter(
                (member) => !member.accessDisabled && (!running || member.id === snapshot.memberId),
              )
              .map((member) => ({ value: member.id, label: member.name }))}
            initial={snapshot.memberId}
            onChange={setAssignee}
          />
          <Options
            name="group"
            label={t("分组", "Group")}
            options={groupOptions(teamTaskGroups(team, snapshot.tasks))}
          />
        </div>
      )}
      <MessageFeedback>{error}</MessageFeedback>
      <div className="modal-actions">
        <Button type="button" disabled={busy} onClick={onClose}>
          {t("取消", "Cancel")}
        </Button>
        <Button type="submit" className="primary" loading={busy} disabled={!team}>
          {local
            ? t("确认分派", "Confirm assignment")
            : parent
              ? t("创建子任务", "Create subtask")
              : assignee === snapshot.memberId
                ? t("创建任务", "Create task")
                : t("创建并分派", "Create and assign")}
        </Button>
      </div>
    </form>
  );
  return inCreateDialog ? (
    form
  ) : (
    <Modal title={label} className="team-collaboration-modal" onClose={busy ? () => {} : onClose}>
      {form}
    </Modal>
  );
}

const stages: CollaborationStage[] = ["offered", "clarify", "ready", "running", "review", "done"];

type DetailsAction = "decline" | "deliver" | "review" | "progress" | "classify-task";
type DetailTab = "details" | "comments" | "activity";
type CommentView = "comments" | "discussions";

function TaskDiscussionReplies({
  team,
  thread,
}: {
  team: CollaborationTeam;
  thread: CollaborationThread;
}) {
  const deviceId = useTeamComputer();
  const [replies, setReplies] = useState<TeamChatMessage[]>([]);
  const [draft, setDraft] = useState(emptyTeamCommentDraft);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const topicId = thread.chatMessageId;

  useEffect(() => {
    if (!topicId) return;
    let live = true;
    let reading = false;
    async function load() {
      if (reading) return;
      reading = true;
      try {
        const result = await teamCall<TeamChatDiscussionReplies>(deviceId, "team_chat_topics", {
          teamId: team.id,
          discussionId: topicId,
        });
        if (live) {
          setReplies(result.messages);
          setError("");
        }
      } catch (reason) {
        if (live) setError(errorText(reason));
      } finally {
        reading = false;
      }
    }
    void load();
    const timer = window.setInterval(load, 1800);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [deviceId, team.id, topicId]);

  async function send(text: string, files: TeamChatUpload[]) {
    if (!topicId || sending) return;
    setSending(true);
    setError("");
    try {
      await sendTeamChat(deviceId, team.id, {
        commandId: uid(),
        text,
        mentions: [],
        replyTo: topicId,
        ...(files.length ? { files } : {}),
      });
      setDraft(emptyTeamCommentDraft);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="team-task-thread-replies" aria-label={t("讨论回复", "Discussion replies")}>
      {!!replies.length && (
        <ol>
          {replies.map((message) => {
            const member = team.members.find(({ id }) => id === message.author);
            const name = member?.name ?? t("已离队成员", "Former member");
            return (
              <li key={message.id}>
                <TeamMemberAvatar name={name} avatar={member?.avatar} />
                <div>
                  <div className="team-task-thread-reply-meta">
                    <strong>{name}</strong>
                    <time dateTime={new Date(message.at).toISOString()}>
                      {new Date(message.at).toLocaleString()}
                    </time>
                  </div>
                  {message.text && <p>{message.text}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <MessageFeedback>{error}</MessageFeedback>
      <TeamCommentComposer
        draft={draft}
        onDraft={setDraft}
        onSend={(text, files) => void send(text, files)}
        label={t("回复此话题", "Reply to this discussion")}
        placeholder={t("回复此话题…", "Reply to this discussion…")}
        sendLabel={t("发送回复", "Post reply")}
        maxLength={8000}
        busy={sending}
        sending={sending}
        allowFiles
      />
    </section>
  );
}

export function TeamTaskDetail({
  task,
  snapshot,
  onTask,
  local,
  focusDetails,
  execution,
}: {
  task: CollaborationTask;
  snapshot: CollaborationState;
  onTask: (id: string) => void;
  local?: TaskInboxItem;
  focusDetails?: boolean;
  execution?: { open: () => void; ready: boolean };
}) {
  const [form, setForm] = useState<DetailsAction>();
  const [assignment, setAssignment] = useState<{ taskId: string; action: AssignmentAction }>();
  const [split, setSplit] = useState(false);
  const [tab, setTab] = useState<DetailTab>("details");
  const [commentView, setCommentView] = useState<CommentView>(() =>
    task.threads.some((thread) => thread.chatMessageId) ? "discussions" : "comments",
  );
  const [commentId, setCommentId] = useState(task.id);
  const [collapsedCommentNodes, setCollapsedCommentNodes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const tabsId = useId();
  const detailsTab = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const { busy, error, submit } = useTeamAction();
  const deviceId = useTeamComputer();
  const commentTree = useMemo(() => {
    const root = collaborationRoot(snapshot.tasks, task);
    return teamTaskForest(snapshot.tasks, { root, collapsed: collapsedCommentNodes });
  }, [task, snapshot.tasks, collapsedCommentNodes]);
  useEffect(() => {
    if (focusDetails && document.activeElement === document.body)
      detailsTab.current?.focus({ preventScroll: true });
  }, [focusDetails]);
  const team = snapshot.teams.find((team) => team.id === task.teamId);
  if (!team) return null;
  const currentTeam = team;
  const assignmentTask = snapshot.tasks.find(({ id }) => id === assignment?.taskId);
  const assignee = task.assignee === snapshot.memberId;
  const assigner = task.assigner === snapshot.memberId;
  const reviewer = task.reviewer === snapshot.memberId;
  const commentTask = commentTree.tasksById.get(commentId) ?? task;
  const working = ["clarify", "ready", "running"].includes(task.stage);
  const delivery = task.deliveries.at(-1);
  const rev = { taskId: task.id, revision: task.revision };
  const history = [...task.events].reverse();
  const localStage = local && taskInboxStage(local);
  const {
    blockingDiscussion,
    pendingChildren,
    blocked: blocks,
  } = teamDeliveryBlockers(task, snapshot.tasks);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = read(event.currentTarget);
    let input: TeamCommand;
    switch (form) {
      case "decline":
        input = { action: "decline", ...rev, note: value("note") };
        break;
      case "progress": {
        const phase = value("stage");
        input = {
          action: "progress",
          ...rev,
          stage: phase === "running" || phase === "clarify" ? phase : "ready",
          summary: value("summary"),
        };
        break;
      }
      case "classify-task":
        input = {
          action: "classify-task",
          ...rev,
          ...teamTaskGroupFields(currentTeam, value("group"), task.type),
        };
        break;
      default:
        return;
    }
    void submit(input, () => setForm(undefined));
  }

  function openDiscussionChat(messageId?: string) {
    openTeamChat(task.teamId, deviceId, messageId);
  }

  const discussions = commentTask.threads;

  function renderThread(thread: CollaborationThread) {
    const author = thread.messages[0]?.author === snapshot.memberId;
    const role = currentTeam.members.find(({ id }) => id === snapshot.memberId)?.role;
    const canResolve = thread.chatMessageId
      ? author || role === "owner" || role === "admin"
      : canBlockTaskDiscussion(commentTask, snapshot.memberId) || (!thread.blocking && author);
    return (
      <details
        className="team-task-thread"
        key={thread.id}
        open={(thread.blocking && !thread.resolved) || undefined}
      >
        <summary>
          <ChevronRight className="team-task-disclosure" size={14} aria-hidden="true" />
          <span className="team-task-record-title">
            <strong>{thread.title}</strong>
            <small>{thread.anchor}</small>
          </span>
          {thread.chatMessageId ? (
            <DiscussionBadge status={teamDiscussionStatus(thread)} />
          ) : (
            <TeamTaskStatus
              stage={thread.resolved ? "done" : thread.blocking ? "clarify" : "ready"}
              label={
                thread.resolved
                  ? t("已解决", "Resolved")
                  : thread.blocking
                    ? t("阻塞交付", "Blocking delivery")
                    : t("讨论中", "Open")
              }
            />
          )}
          {thread.chatMessageId && thread.blocking && !thread.resolved && (
            <span className="badge">{t("阻塞交付", "Blocking delivery")}</span>
          )}
          {thread.chatMessageId && (
            <Button
              type="button"
              className="secondary team-task-thread-chat"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openDiscussionChat(thread.chatMessageId);
              }}
            >
              {t("打开团队群聊", "Open team chat")}
            </Button>
          )}
        </summary>
        {thread.messages
          .filter((entry) => entry.text)
          .map((entry) => (
            <div className="team-task-thread-message" key={entry.id}>
              <TeamMemberAvatar
                name={named(currentTeam, entry.author)}
                avatar={currentTeam.members.find(({ id }) => id === entry.author)?.avatar}
              />
              <div>
                <small>
                  {named(currentTeam, entry.author)} · {new Date(entry.at).toLocaleString()}
                </small>
                <p>{entry.text}</p>
              </div>
            </div>
          ))}
        {thread.conclusion && (
          <p>
            <strong>{t("结论", "Resolution")} </strong>
            {thread.conclusion}
          </p>
        )}
        {thread.chatMessageId
          ? !thread.resolved && <TaskDiscussionReplies team={currentTeam} thread={thread} />
          : !thread.resolved &&
            commentTask.stage !== "done" && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const current = event.currentTarget;
                  const button = (event.nativeEvent as SubmitEvent)
                    .submitter as HTMLButtonElement | null;
                  const action =
                    thread.chatMessageId || button?.value === "resolve" ? "resolve" : "reply";
                  void submit(
                    {
                      action,
                      taskId: commentTask.id,
                      revision: commentTask.revision,
                      threadId: thread.id,
                      text: read(current)("text"),
                    },
                    () => current.reset(),
                  );
                }}
              >
                <Field
                  name="text"
                  label={
                    thread.chatMessageId
                      ? t("讨论结论", "Resolution")
                      : canResolve
                        ? t("回复或记录结论", "Reply or record resolution")
                        : t("讨论回复", "Discussion reply")
                  }
                  multiline
                  max={8000}
                />
                {!thread.chatMessageId && (
                  <Button type="submit" className="secondary" value="reply" disabled={busy}>
                    {t("回复", "Reply")}
                  </Button>
                )}
                {canResolve && (
                  <Button type="submit" className="plain" value="resolve" disabled={busy}>
                    {t("确认结论", "Resolve")}
                  </Button>
                )}
              </form>
            )}
      </details>
    );
  }

  const actionLabel = {
    decline: t("退回任务", "Return task"),
    deliver: t("提交交付", "Submit delivery"),
    review: t("验收交付", "Review delivery"),
    progress: t("更新进展", "Update progress"),
    "classify-task": t("调整分组", "Change group"),
  };
  const configureExecution = working && assignee && execution?.ready;
  const showExecution = working && assignee && localStage === "running" && execution;
  const canDeliver = !task.summaryOnly && assignee && working;
  const deliveryDisabled = busy || blocks || localStage === "running";
  const menuItems: Parameters<typeof Menu>[0]["items"] = teamAssignmentMenu(
    task,
    snapshot,
    (action) => setAssignment({ taskId: task.id, action }),
  );
  if (canDeliver && (configureExecution || showExecution))
    menuItems.push({
      label: actionLabel.deliver,
      onSelect: () => setForm("deliver"),
      disabled: deliveryDisabled,
    });
  if (canDeliver)
    menuItems.push({ label: actionLabel.progress, onSelect: () => setForm("progress") });
  if ((assignee || assigner) && working)
    menuItems.push({
      label: t("拆分子任务", "Split subtask"),
      onSelect: () => setSplit(true),
    });
  if (canChangeTeamTaskGroup(task, snapshot.memberId))
    menuItems.push({
      label: actionLabel["classify-task"],
      onSelect: () => setForm("classify-task"),
    });
  const tabs = [
    { id: "details", label: t("任务详情", "Task details"), icon: ListChecks },
    { id: "comments", label: t("评论交流", "Comments & discussion"), icon: MessageSquare },
    { id: "activity", label: t("任务动态", "Activity"), icon: Activity },
  ] as const;
  const canAccept = !task.summaryOnly && assignee && task.stage === "offered";
  const canReview = !task.summaryOnly && reviewer && task.stage === "review";

  function selectTab(next: DetailTab) {
    if (tab === next) return;
    setTab(next);
    if (body.current) body.current.scrollTop = 0;
  }

  return (
    <div className="team-task-detail">
      <div
        className="team-task-detail-tabs"
        role="tablist"
        aria-label={t("团队任务内容", "Team task content")}
      >
        {tabs.map(({ id, label, icon: Icon }, index) => (
          <Button
            key={id}
            ref={id === "details" ? detailsTab : undefined}
            id={`${tabsId}-${id}`}
            type="button"
            className="plain"
            role="tab"
            aria-selected={tab === id}
            aria-controls={`${tabsId}-${id}-panel`}
            tabIndex={tab === id ? 0 : -1}
            onClick={() => selectTab(id)}
            onKeyDown={(event) => {
              const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
              if (!keys.includes(event.key)) return;
              event.preventDefault();
              const next =
                tabs[
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? tabs.length - 1
                      : (index + (event.key === "ArrowLeft" ? -1 : 1) + tabs.length) % tabs.length
                ].id;
              selectTab(next);
              document.getElementById(`${tabsId}-${next}`)?.focus();
            }}
          >
            <Icon size={15} aria-hidden="true" /> {label}
          </Button>
        ))}
      </div>
      <MessageFeedback>{error}</MessageFeedback>
      <div className="team-task-detail-scroll" ref={body}>
        <div
          className="team-task-detail-panel"
          id={`${tabsId}-details-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-details`}
          hidden={tab !== "details"}
          tabIndex={0}
        >
          <dl className="team-task-people">
            <div>
              <dt>{t("分派人", "Assigned by")}</dt>
              <dd>{named(team, task.assigner)}</dd>
            </div>
            <div>
              <dt>{t("执行人", "Assignee")}</dt>
              <dd>{named(team, task.assignee)}</dd>
            </div>
            <div>
              <dt>{t("验收人", "Reviewer")}</dt>
              <dd>{named(team, task.reviewer)}</dd>
            </div>
          </dl>
          {task.summaryOnly ? (
            <section className="team-task-section">
              <div className="team-task-current-status">
                <h3>{t("当前状态", "Current status")}</h3>
                <TeamTaskStatus stage={task.stage} assignee={task.assignee} />
              </div>
              {task.progress && <p>{task.progress}</p>}
              <p className="team-collaboration-muted">
                {t(
                  "团队成员可查看任务动态并参与评论和讨论。任务说明与设备上下文按参与权限开放。",
                  "Team members can follow activity, comment and discuss this task. Task instructions and device context require participant access.",
                )}
              </p>
            </section>
          ) : (
            <>
              <section className="team-task-section">
                <h3>{t("任务说明", "Task description")}</h3>
                <p>{task.instruction}</p>
              </section>
              <TeamTaskContext
                task={task}
                team={team}
                memberId={snapshot.memberId}
                canShare={!!local && assignee}
              />
            </>
          )}
        </div>
        <div
          className="team-task-detail-panel team-task-comments-panel"
          id={`${tabsId}-comments-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-comments`}
          hidden={tab !== "comments"}
          tabIndex={0}
        >
          <div className="team-task-comment-workspace">
            <section className="team-task-comment-tree" aria-labelledby={`${tabsId}-comment-tree`}>
              <h3 id={`${tabsId}-comment-tree`}>{t("任务关系", "Related tasks")}</h3>
              <TeamTaskTree
                nodes={commentTree.nodes}
                depth={commentTree.depth}
                selectedId={commentTask.id}
                memberName={(id) => named(team, id)}
                onSelect={setCommentId}
                collapsed={collapsedCommentNodes}
                onToggle={(id) =>
                  setCollapsedCommentNodes((previous) => {
                    const next = new Set(previous);
                    if (!next.delete(id)) next.add(id);
                    return next;
                  })
                }
                compact
                label={t("选择评论任务", "Choose a task to comment on")}
              />
            </section>
            <div className="team-task-comment-content">
              <header className="team-task-comment-controls">
                <h3 title={commentTask.title}>{commentTask.title}</h3>
                <div className="team-task-comment-actions">
                  {commentTask.id !== task.id && (
                    <TeamTaskAssignmentMenu
                      task={commentTask}
                      snapshot={snapshot}
                      open={(action) => setAssignment({ taskId: commentTask.id, action })}
                      inDetail
                    />
                  )}
                  <TeamTaskDiscussionButton
                    key={commentTask.id}
                    task={commentTask}
                    teamName={team.name}
                    memberId={snapshot.memberId}
                    disabled={busy}
                  />
                </div>
              </header>
              <div
                className="team-task-comment-subtabs"
                role="tablist"
                aria-label={t("评论和讨论", "Comments and discussions")}
              >
                {(
                  [
                    ["comments", t("评论", "Comments")],
                    ["discussions", t("讨论", "Discussions")],
                  ] as const
                ).map(([id, label]) => (
                  <Button
                    key={id}
                    className="plain"
                    role="tab"
                    aria-selected={commentView === id}
                    onClick={() => setCommentView(id)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              {commentView === "comments" ? (
                <TeamTaskComments
                  task={commentTask}
                  memberName={(id) => named(currentTeam, id)}
                  memberAvatar={(id) =>
                    currentTeam.members.find((member) => member.id === id)?.avatar
                  }
                />
              ) : (
                <section
                  className="team-task-discussion-list"
                  aria-label={t("讨论", "Discussions")}
                >
                  {discussions.length ? (
                    discussions.map(renderThread)
                  ) : (
                    <p className="team-collaboration-muted">
                      {t("暂无群聊讨论", "No group discussions yet")}
                    </p>
                  )}
                </section>
              )}
            </div>
          </div>
        </div>
        <div
          className="team-task-detail-panel"
          id={`${tabsId}-activity-panel`}
          role="tabpanel"
          aria-labelledby={`${tabsId}-activity`}
          hidden={tab !== "activity"}
          tabIndex={0}
        >
          <section className="team-task-section">
            <div className="team-task-current-status">
              <h3>{t("当前状态", "Current status")}</h3>
              <TeamTaskStatus stage={task.stage} assignee={task.assignee} />
            </div>
            {task.progress && <p>{task.progress}</p>}
          </section>
          {!task.summaryOnly && !!task.deliveries.length && (
            <section className="team-task-section">
              <h3>{t("交付与验收", "Deliveries and reviews")}</h3>
              {[...task.deliveries].reverse().map((item) => (
                <TeamDeliveryCard key={item.version} taskId={task.id} delivery={item} />
              ))}
            </section>
          )}
          <section className="team-task-section">
            <h3>{t("历史记录", "History")}</h3>
            {history.length ? (
              <ol className="team-task-history">
                {history.map((item) => (
                  <li key={item.id}>
                    <span>{item.text}</span>
                    <small>
                      {named(team, item.author)} · {new Date(item.at).toLocaleString()}
                    </small>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="team-collaboration-muted">
                {t("暂无任务动态。", "No task activity yet.")}
              </p>
            )}
          </section>
        </div>
      </div>
      {(canAccept || canDeliver || canReview || !!menuItems.length) && (
        <footer className="team-task-detail-footer" aria-label={t("任务操作", "Task actions")}>
          {blocks && canDeliver && (
            <p className="team-task-blocked">
              <ShieldAlert size={15} aria-hidden="true" />
              {blockingDiscussion && pendingChildren
                ? t(
                    "交付前需解决阻塞讨论，并完成子任务验收。",
                    "Resolve blocking discussions and complete subtask reviews before delivery.",
                  )
                : blockingDiscussion
                  ? t("解决阻塞讨论后可提交交付。", "Resolve blocking discussions before delivery.")
                  : t("子任务全部验收后可提交交付。", "Complete subtask reviews before delivery.")}
            </p>
          )}
          <div className="team-task-detail-actions">
            {!!menuItems.length && (
              <Menu
                label={t("更多协作操作", "More collaboration actions")}
                trigger={
                  <Button
                    className="secondary team-task-more-actions"
                    disabled={busy}
                    aria-label={t("更多协作操作", "More collaboration actions")}
                    title={t("更多协作操作", "More collaboration actions")}
                  >
                    <MoreHorizontal size={16} aria-hidden="true" />
                    <span>{t("更多协作操作", "More collaboration actions")}</span>
                  </Button>
                }
                items={menuItems}
              />
            )}
            {canAccept && !assigner && (
              <Button className="secondary" disabled={busy} onClick={() => setForm("decline")}>
                {actionLabel.decline}
              </Button>
            )}
            {canAccept && (
              <Button
                className="primary"
                loading={busy}
                onClick={() => void submit({ action: "accept", ...rev }, () => onTask(task.id))}
              >
                {t("接收任务", "Accept assignment")}
              </Button>
            )}
            {(configureExecution || showExecution) && execution && (
              <Button className="primary" disabled={busy} onClick={execution.open}>
                {configureExecution
                  ? t("前往执行", "Go to execution")
                  : t("查看执行会话", "View execution session")}
              </Button>
            )}
            {canDeliver && !configureExecution && !showExecution && (
              <Button
                className="primary"
                disabled={deliveryDisabled}
                onClick={() => setForm("deliver")}
              >
                {actionLabel.deliver}
              </Button>
            )}
            {canReview && (
              <Button
                className="primary"
                disabled={busy || !delivery}
                onClick={() => setForm("review")}
              >
                {actionLabel.review}
              </Button>
            )}
          </div>
        </footer>
      )}
      {split && (
        <TeamTaskForm
          snapshot={snapshot}
          parent={task}
          onClose={() => setSplit(false)}
          onTask={onTask}
        />
      )}
      {assignment && assignmentTask && (
        <TeamTaskAssignmentDialog
          task={assignmentTask}
          snapshot={snapshot}
          action={assignment.action}
          onClose={() => setAssignment(undefined)}
        />
      )}
      {form === "deliver" || form === "review" ? (
        <TeamTaskDeliveryDialog
          task={task}
          action={form}
          blocked={blocks}
          onClose={() => setForm(undefined)}
        />
      ) : (
        form && (
          <Modal
            title={actionLabel[form]}
            className="team-collaboration-modal"
            onClose={() => {
              if (!busy) setForm(undefined);
            }}
          >
            <form onSubmit={save}>
              {form === "decline" && (
                <Field
                  name="note"
                  label={t("退回原因", "Reason for return")}
                  multiline
                  max={2000}
                />
              )}
              {form === "progress" && (
                <>
                  <Options
                    name="stage"
                    label={t("阶段", "Stage")}
                    initial={task.stage}
                    options={stages
                      .filter((stage) => ["clarify", "ready", "running"].includes(stage))
                      .map((stage) => ({ value: stage, label: collaborationStageName(stage) }))}
                  />
                  <Field
                    name="summary"
                    label={t("最新进展", "Latest progress")}
                    initial={task.progress}
                    multiline
                    max={4000}
                    required={false}
                  />
                </>
              )}
              {form === "classify-task" && (
                <Options
                  name="group"
                  label={t("分组", "Group")}
                  initial={teamTaskGroup(task)}
                  options={groupOptions(teamTaskGroups(team, snapshot.tasks))}
                />
              )}
              <MessageFeedback>{error}</MessageFeedback>
              <div className="modal-actions">
                <Button type="button" disabled={busy} onClick={() => setForm(undefined)}>
                  {t("取消", "Cancel")}
                </Button>
                <Button type="submit" className="primary" loading={busy}>
                  {actionLabel[form]}
                </Button>
              </div>
            </form>
          </Modal>
        )
      )}
    </div>
  );
}
