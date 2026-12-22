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
  runId,
  workIds,
  variant = "compact",
}: {
  sessionId: string;
  runId?: string;
  workIds?: string[];
  variant?: "compact" | "panel" | "message";
}) {
  const work = useLumoWork(sessionId);
  const remote = computerReference(sessionId);
  const snapshot = useComputerConnection(remote?.deviceId || "")?.snapshot;
  const localAgents = useHub((s) => (remote ? undefined : s.agents));
  const localRoles = useHub((s) => (remote ? undefined : s.roles));
  const agents = remote ? snapshot?.agents : localAgents;
  const roles = remote ? snapshot?.roles : localRoles;
  return (
    <LumoWorkList
      work={work}
      runId={runId}
      workIds={workIds}
      variant={variant}
      agentName={(id) => agents?.find((agent) => agent.id === id)?.name}
      roleName={(id) => roles?.find((role) => role.id === id)?.name}
      onOpen={(item) => openLumoWork(sessionId, item)}
      onSettings={() =>
        useHub.getState().update({ page: "settings", settingsTarget: { tab: "lumo" } })
      }
    />
  );
}

export function LumoWorkList({
  work,
  runId,
  workIds,
  variant = "compact",
  agentName,
  roleName,
  onOpen,
  onSettings,
}: {
  work: LumoWork[];
  runId?: string;
  workIds?: string[];
  variant?: "compact" | "panel" | "message";
  agentName: (id: string) => string | undefined;
  roleName: (id?: string) => string | undefined;
  onOpen: (item: LumoWork) => void;
  onSettings?: () => void;
}) {
  const receipt = !!workIds?.length;
  const scoped =
    runId || receipt
      ? work.filter((item) => (runId && item.sourceRunId === runId) || workIds?.includes(item.id))
      : work;
  const shown = visibleLumoWork(scoped, variant);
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
        const status = lumoWorkStatus(state);
        const task = item.kind === "task";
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
            ? "回答问题"
            : state === "permission" || state === "approval"
              ? "处理授权"
              : state === "review"
                ? "查看执行结果"
                : task
                  ? "查看任务详情"
                  : item.teamId
                    ? "查看团队会话"
                    : "查看会话";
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
                  "团队会话"
                ) : (
                  <>
                    {task ? "任务" : "会话"} ·{" "}
                    {roleName(item.roleId) || agentName(item.agentId) || item.agentId}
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
      <section className="lumo-message-work" aria-label={receipt ? "关联工作进度" : "本轮派发"}>
        <small>{receipt ? "关联工作进度" : `已安排 ${shown.length} 项工作`}</small>
        {rows}
      </section>
    );
  if (variant === "compact")
    return (
      <details className="lumo-tasks" open={attention > 0 || undefined}>
        <summary>Lumo 当前有 {shown.length} 项工作进行中</summary>
        {rows}
      </details>
    );
  return (
    <section className="lumo-work-panel" aria-label="管家派发概览">
      <header>
        <strong>已安排的工作</strong>
        {onSettings && (
          <Button aria-label="管家设置" className="icon-button" onClick={onSettings}>
            <Settings2 size={14} />
          </Button>
        )}
      </header>
      <div className="lumo-work-counts" aria-live="polite">
        <span>
          <CircleDot size={13} />
          {running} 进行中
        </span>
        {attention > 0 && (
          <span className="lumo-work-attention">
            <CircleAlert size={13} />
            {attention} 待处理
          </span>
        )}
        <span>
          <CircleCheck size={13} />
          {completed} 已完成
        </span>
      </div>
      {shown.length ? (
        rows
      ) : (
        <p className="form-hint">
          需要独立执行时，安排的任务和会话会显示在这里。普通问答由管家直接处理。
        </p>
      )}
    </section>
  );
}
