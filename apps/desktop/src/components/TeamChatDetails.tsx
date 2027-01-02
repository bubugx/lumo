import { useTeamComputer } from "../lib/computer-teams";
import { setComputerScope } from "../lib/computer-workspace";
import { Button, Empty } from "@lumo/ui";
import { ListTodo, MessagesSquare, UsersRound, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  CollaborationStage,
  CollaborationTask,
  CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import {
  collaborationStageName,
  sharedTaskKey,
  useTeamCollaboration,
} from "../lib/team-collaboration";
import { Select } from "./Select";
import { t } from "../lib/i18n";
import { useHub } from "../lib/store";
import { TeamMemberAvatar } from "./TeamMemberProfile";
import { ResizeHandle } from "./ResizeHandle";
import { TeamChatDiscussions, type ChatTopic } from "./TeamChatDiscussions";
import { TeamChatReplySettings } from "./TeamChatReplySettings";
import { TeamChatTaskCard } from "./TeamChatTaskCard";
import type { TeamChatPending } from "@lumo/protocol/team-chat";

export function openChatTask(teamId: string, taskId?: string, deviceId?: string) {
  setComputerScope("tasks", deviceId ?? "local");
  useHub.getState().update({
    page: "inbox",
    inboxTeamId: teamId,
    inboxTargetId: taskId ? sharedTaskKey(taskId) : undefined,
  });
}

export function TeamChatDetails({
  team,
  tasks,
  self,
  topics,
  requested,
  hidden,
  pending,
  recalled,
  recalling,
  recall,
  jump,
  close,
}: {
  team: CollaborationTeam;
  tasks: CollaborationTask[];
  self: string;
  topics: ChatTopic[];
  requested?: { messageId: string };
  hidden?: boolean;
  pending: TeamChatPending[];
  recalled: string[];
  recalling?: string;
  recall: (id: string) => Promise<void>;
  jump: (messageId: string) => void;
  close: () => void;
}) {
  const deviceId = useTeamComputer();
  const [view, setView] = useState<"tasks" | "discussions" | "members">(
    requested ? "discussions" : "tasks",
  );
  const [stage, setStage] = useState<TaskFilter>("all");
  const [discussion, setDiscussion] = useState(requested?.messageId);
  const list = useRef<HTMLDivElement>(null);
  const widthKey = "lumo.team-chat-details-width";
  const min = 270;
  const max = 580;
  const [width, setWidth] = useState(() => {
    try {
      const value = Number(localStorage.getItem(widthKey));
      if (value >= min && value <= max) return value;
    } catch {
      /* Keep the default width when preferences are unavailable. */
    }
    return 320;
  });
  useEffect(() => {
    if (requested) {
      setView("discussions");
      setDiscussion(requested.messageId);
    }
  }, [requested]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [view, discussion, stage]);
  function resize(value: number) {
    setWidth(value);
    try {
      localStorage.setItem(widthKey, String(value));
    } catch {
      /* Resize still works for this view. */
    }
  }
  return (
    <aside
      className="team-chat-details"
      aria-label={t("群聊详情", "Chat details")}
      hidden={hidden}
      style={{ width: `min(${width}px, var(--team-chat-details-limit))` }}
    >
      <ResizeHandle
        label={t("调整群聊详情宽度", "Resize chat details")}
        value={width}
        onChange={resize}
        min={min}
        max={max}
        reverse
      />
      <header>
        <strong>{t("群聊详情", "Chat details")}</strong>
        <Button
          className="icon-button"
          aria-label={t("收起群聊详情", "Close chat details")}
          onClick={close}
        >
          <X size={16} />
        </Button>
      </header>
      <nav aria-label={t("群聊详情视图", "Chat detail views")}>
        <Button className="plain" aria-pressed={view === "tasks"} onClick={() => setView("tasks")}>
          <ListTodo size={14} />
          {t("任务", "Tasks")}
        </Button>
        <Button
          className="plain"
          aria-pressed={view === "discussions"}
          onClick={() => setView("discussions")}
        >
          <MessagesSquare size={14} aria-hidden="true" />
          {t("讨论", "Discussions")}
        </Button>
        <Button
          className="plain"
          aria-pressed={view === "members"}
          onClick={() => setView("members")}
        >
          <UsersRound size={14} />
          {t("成员", "Members")}
        </Button>
      </nav>
      <div className="team-chat-detail-list" ref={list}>
        {view === "tasks" ? (
          <ChatTasks
            team={team}
            tasks={tasks}
            stage={stage}
            onStage={setStage}
            open={(id) => openChatTask(team.id, id, deviceId)}
          />
        ) : view === "discussions" ? (
          <TeamChatDiscussions
            team={team}
            self={self}
            topics={topics}
            pending={pending}
            recalled={recalled}
            recalling={recalling}
            recall={recall}
            selected={discussion}
            select={setDiscussion}
            openTask={(id) => openChatTask(team.id, id, deviceId)}
            jump={jump}
          />
        ) : (
          <>
            <TeamChatReplySettings key={JSON.stringify([deviceId, team.id])} teamId={team.id} />
            {team.members.map((member) => (
              <div className="team-chat-detail-member" key={member.id}>
                <TeamMemberAvatar {...member} />
                <span>{member.name}</span>
                {member.accessDisabled ? (
                  <span className="badge">{t("已停用", "Disabled")}</span>
                ) : (
                  <span className="muted">
                    {member.role === "owner"
                      ? t("所有者", "Owner")
                      : member.role === "admin"
                        ? t("管理员", "Admin")
                        : t("成员", "Member")}
                  </span>
                )}
              </div>
            ))}
          </>
        )}
      </div>
      {view !== "discussions" && (
        <footer>
          {view === "tasks" ? (
            <Button
              className="secondary"
              onClick={() => openChatTask(team.id, undefined, deviceId)}
            >
              {t("打开任务管理", "Open task management")}
            </Button>
          ) : (
            <Button
              className="secondary"
              onClick={() => {
                setComputerScope("teams", deviceId ?? "local");
                useTeamCollaboration.setState({
                  selectedTeamId: team.id,
                  requestedView: "members",
                });
                useHub.getState().update({ page: "teams" });
              }}
            >
              {t("管理成员", "Manage members")}
            </Button>
          )}
        </footer>
      )}
    </aside>
  );
}

const stages = ["unassigned", "offered", "clarify", "ready", "running", "review", "done"] as const;
type TaskFilter = "all" | "unassigned" | CollaborationStage;

function ChatTasks({
  team,
  tasks,
  stage,
  onStage,
  open,
}: {
  team: CollaborationTeam;
  tasks: CollaborationTask[];
  stage: TaskFilter;
  onStage: (stage: TaskFilter) => void;
  open: (id: string) => void;
}) {
  const matching = tasks.filter((task) => {
    const status = task.stage === "offered" && !task.assignee ? "unassigned" : task.stage;
    return stage === "all" || stage === status;
  });
  const members = new Map(team.members.map((member) => [member.id, member]));
  return (
    <>
      <Select
        label={t("筛选任务状态", "Filter tasks by status")}
        value={stage}
        options={[
          { value: "all", label: t("全部状态", "All statuses") },
          ...stages.map((value) => ({
            value,
            label:
              value === "unassigned"
                ? collaborationStageName("offered", "")
                : collaborationStageName(value),
          })),
        ]}
        onValueChange={(value) => onStage(value as TaskFilter)}
      />
      {matching.length ? (
        <div className="team-chat-task-cards">
          {matching.map((task) => (
            <TeamChatTaskCard
              key={task.id}
              task={task}
              assignee={members.get(task.assignee)}
              open={() => open(task.id)}
            />
          ))}
        </div>
      ) : (
        <Empty
          className="team-chat-detail-empty"
          size="compact"
          role="status"
          image={<ListTodo />}
          title={
            tasks.length
              ? t("暂无符合条件的任务", "No matching tasks")
              : t("本团队暂无任务", "No team tasks yet")
          }
          description={
            tasks.length
              ? t("试试切换任务状态。", "Try a different task status.")
              : t(
                  "在任务管理中新建任务后，就会显示在这里。",
                  "New tasks from task management appear here.",
                )
          }
        />
      )}
    </>
  );
}
