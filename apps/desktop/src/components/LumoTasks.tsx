import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import {
  ArrowUpRight,
  CircleAlert,
  CircleCheck,
  CircleDot,
  ListTodo,
  MessageSquare,
  Settings2,
  Users,
} from "lucide-react";
import {
  lumoWorkNeedsAttention,
  lumoWorkState,
  lumoWorkStatus,
  type LumoWork,
} from "@lumo/protocol/lumo";
import {
  deletedLumoTaskNotice,
  useLumoWork,
  openLumoWork,
  visibleLumoWork,
} from "../lib/lumo-work";
import { useHub } from "../lib/store";
import { computerReference } from "../lib/computer-identity";
import { useComputerConnection } from "../lib/computer-workspace";
import "./LumoTasks.less";

export function LumoTasks({
  sessionId,
  messageWork,
  relatedWork,
  variant = "compact",
}: {
  sessionId: string;
  messageWork?: LumoWork[];
  relatedWork?: boolean;
  variant?: "compact" | "panel" | "message";
}) {
  const work = useLumoWork(messageWork ? "" : sessionId);
  const remote = computerReference(sessionId);
  const snapshot = useComputerConnection(remote?.deviceId || "")?.snapshot;
  const localAgents = useHub((s) => (remote ? undefined : s.agents));
  const localRoles = useHub((s) => (remote ? undefined : s.roles));
  const localWorkspaces = useHub((s) => (remote ? undefined : s.workspaces));
  const agents = remote ? snapshot?.agents : localAgents;
  const roles = remote ? snapshot?.roles : localRoles;
  return (
    <LumoWorkList
      work={messageWork ?? work}
      relatedWork={relatedWork}
      variant={variant}
      agentName={(id) => agents?.find((agent) => agent.id === id)?.name}
      roleName={(id) => roles?.find((role) => role.id === id)?.name}
      projectName={(id) =>
        (remote ? snapshot?.workspaces : localWorkspaces)?.find((project) => project.id === id)
          ?.name
      }
      onOpen={(item) => openLumoWork(sessionId, item)}
      onSettings={() =>
        useHub.getState().update({ page: "settings", settingsTarget: { tab: "lumo" } })
      }
    />
  );
}

export function LumoWorkList({
  work,
  relatedWork,
  variant = "compact",
  agentName,
  roleName,
  projectName,
  onOpen,
  onSettings,
}: {
  work: LumoWork[];
  relatedWork?: boolean;
  variant?: "compact" | "panel" | "message";
  agentName: (id: string) => string | undefined;
  roleName: (id?: string) => string | undefined;
  projectName?: (id: string) => string | undefined;
  onOpen: (item: LumoWork) => void;
  onSettings?: () => void;
}) {
  const shown = visibleLumoWork(work, variant);
  if (!shown.length && variant !== "panel") return null;
  const states = shown.map(lumoWorkState);
  const running = states.filter((state) =>
    ["thinking", "running", "queued", "accepted", "pending", "stopping"].includes(state),
  ).length;
  const attention = states.filter(lumoWorkNeedsAttention).length;
  const completed = states.filter((state) => ["completed", "succeeded"].includes(state)).length;
  const rows = (
    <div className="lumo-work-list">
      {shown.map((item, index) => {
        const state = states[index];
        const status = lumoWorkStatus(state, translate);
        const task = item.kind === "task";
        const projects = (
          item.workspaceIds?.length ? item.workspaceIds : item.workspaceId ? [item.workspaceId] : []
        )
          .map((id) => projectName?.(id))
          .filter(Boolean);
        if (state === "deleted") {
          return (
            <div key={item.id} className="lumo-work-row lumo-work-deleted">
              <ListTodo size={15} aria-hidden="true" />
              <span>
                <strong>{item.title}</strong>
                <small>{item.notice || deletedLumoTaskNotice}</small>
              </span>
              <em>{status}</em>
            </div>
          );
        }
        const action =
          state === "question"
            ? translate("回答问题", "Answer the question.")
            : state === "permission" || state === "approval"
              ? translate("处理授权", "Authorize")
              : state === "review"
                ? translate("查看执行结果", "View execution results")
                : task
                  ? translate("查看任务详情", "View Task Details")
                  : item.teamId
                    ? translate("查看团队会话", "View Team Sessions")
                    : translate("查看会话", "View session");
        return (
          <Button
            key={item.id}
            className="lumo-work-row"
            onClick={() => onOpen(item)}
            aria-label={`${action}，${item.title}，${status}`}
            title={lumoWorkNeedsAttention(state) ? action : item.reason || item.title}
          >
            {task ? (
              <ListTodo size={15} />
            ) : item.teamId ? (
              <Users size={15} />
            ) : (
              <MessageSquare size={15} />
            )}
            <span>
              <strong>{item.title}</strong>
              <small>
                {item.teamId ? (
                  translate("团队会话", "Team session")
                ) : (
                  <>
                    {task ? translate("任务", "Task") : translate("会话", "Session")} ·{" "}
                    {item.roleName ||
                      roleName(item.roleId) ||
                      agentName(item.agentId) ||
                      item.agentId}
                    {projects.length > 0 && ` · ${projects.join("、")}`}
                  </>
                )}
              </small>
            </span>
            <em data-attention={lumoWorkNeedsAttention(state)}>{status}</em>
            <ArrowUpRight size={13} />
          </Button>
        );
      })}
    </div>
  );
  if (variant === "message")
    return (
      <section
        className="lumo-message-work"
        aria-label={
          relatedWork
            ? translate("关联工作进度", "Linked progress")
            : translate("本轮派发", "Dispatched This Round")
        }
      >
        <small>
          {relatedWork
            ? translate("关联工作进度", "Linked progress")
            : translate("已安排 {0} 项工作", "Scheduled {0} tasks", shown.length)}
        </small>
        {rows}
      </section>
    );
  if (variant === "compact")
    return (
      <details className="lumo-tasks" open={attention > 0 || undefined}>
        <summary>
          {translate("Lumo 当前有 ", "Lumo is currently available ")}
          {shown.length}
          {translate(" 项工作进行中", " Work in progress")}
        </summary>
        {rows}
      </details>
    );
  return (
    <section
      className="lumo-work-panel"
      aria-label={translate("管家派发概览", "Assistant assignments")}
    >
      <header>
        <strong>{translate("已安排的工作", "Scheduled tasks")}</strong>
        {onSettings && (
          <Button
            aria-label={translate("管家设置", "Assistant settings")}
            className="icon-button"
            onClick={onSettings}
          >
            <Settings2 size={14} />
          </Button>
        )}
      </header>
      <div className="lumo-work-counts" aria-live="polite">
        <span>
          <CircleDot size={13} />
          {running}
          {translate(" 进行中", " Ongoing")}
        </span>
        {attention > 0 && (
          <span className="lumo-work-attention">
            <CircleAlert size={13} />
            {attention}
            {translate(" 待处理", " To be handled")}
          </span>
        )}
        <span>
          <CircleCheck size={13} />
          {completed}
          {translate(" 已完成", " Completed")}
        </span>
      </div>
      {shown.length ? (
        rows
      ) : (
        <p className="form-hint">
          {translate(
            "需要独立执行时，安排的任务和会话会显示在这里。普通问答由管家直接处理。",
            "Tasks and sessions started for separate runs appear here. Lumo Assistant handles simple questions directly.",
          )}
        </p>
      )}
    </section>
  );
}
