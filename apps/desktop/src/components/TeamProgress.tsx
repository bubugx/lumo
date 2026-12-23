import { useEffect, useMemo, useState } from "react";
import { teamActivities } from "../lib/team-activity";
import { teamPhases } from "../lib/team-workflow";
import { useHub } from "../lib/store";
import { Button as UiButton } from "@lumo/ui";
import { Check, Loader2, Workflow, Pause, Play } from "lucide-react";
import { teamRunLabels } from "../lib/team-workflow";
import type { Role, Session, TeamRun } from "../lib/types";
import { conversationTeamRun } from "../lib/team-governance";
import "../team-status.less";
import { openTeamConsole } from "../lib/collaboration-actions";
import { patchSession } from "../lib/store";

function rateLimitWait(run?: TeamRun) {
  if (!run || run.tasks.some((task) => task.status === "running")) return;
  return run.tasks.find(
    (task) => task.status === "pending" && task.waitingReason?.startsWith("模型服务限流"),
  )?.waitingReason;
}

/** Execution status and controls remain available without a visualization plugin. */
export function TeamProgress({ session }: { session?: Session }) {
  const roles = useHub((state) => state.roles);
  const run = conversationTeamRun(session);
  if (!session || !run) return null;
  const tasks = run.tasks.filter((t) => t.status !== "superseded" && t.phase === "work");
  const running = tasks.filter((t) => t.status === "running").length;
  const completed = tasks.filter((t) => t.status === "completed").length;
  const active = run.status === "active";
  const awaitingNextRun =
    active &&
    session.execution?.kind === "loop" &&
    session.execution.status === "active" &&
    session.execution.nextRun != null;
  const current =
    run.tasks.find((t) => t.status === "running") || run.tasks.find((t) => t.status === "pending");
  const rateLimit = active ? rateLimitWait(run) : undefined;
  const label = awaitingNextRun
    ? "等待下一轮"
    : rateLimit
      ? "等待模型恢复"
      : active && current
        ? teamPhases[current.phase]
        : teamRunLabels[run.status];
  return (
    <div className={`team-workflow ${run.status}`}>
      <div className="team-progress-summary" role="status">
        {active && !awaitingNextRun ? (
          <Loader2 size={14} className="spin" aria-hidden="true" />
        ) : run.status === "complete" ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <Workflow size={14} aria-hidden="true" />
        )}
        <strong>团队协作</strong>
        <span>{label}</span>
        <span
          className="team-progress-count"
          title={
            run.concurrency?.mode === "custom"
              ? `本轮并发上限为 ${run.concurrency.limit} 项`
              : undefined
          }
        >
          {tasks.length ? `已完成 ${completed} / ${tasks.length}` : "尚未派工"}
          {active && running > 0 && ` · ${running} 项执行中`}
        </span>
      </div>
      <UiButton
        type="button"
        className="plain team-progress-open"
        onClick={() => openTeamConsole(useHub.getState())}
      >
        查看协作
      </UiButton>
      <UiButton
        type="button"
        className="plain team-progress-open"
        onClick={() =>
          patchSession(session.id, (current) => ({
            ...current,
            collaborationView: current.collaborationView === "summary" ? "full" : "summary",
          }))
        }
      >
        {session.collaborationView === "summary" ? "完整记录" : "协作摘要"}
      </UiButton>
      {run.status !== "complete" && (
        <UiButton
          type="button"
          className="team-progress-control"
          aria-label={run.status === "active" ? "暂停协作" : "重新执行协作"}
          onClick={() =>
            void useHub
              .getState()
              .controlTeam(session.id, run.status === "active" ? "pause" : "resume")
              .catch((e) => useHub.getState().notify(String(e)))
          }
        >
          {run.status === "active" ? <Pause size={14} /> : <Play size={14} />}
        </UiButton>
      )}
      {active && !awaitingNextRun && (
        <TeamLiveStatus session={session} roles={roles} rateLimit={rateLimit} />
      )}
    </div>
  );
}

function TeamLiveStatus({
  session,
  roles,
  rateLimit,
}: {
  session: Session;
  roles: Role[];
  rateLimit?: string;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const current = teamActivities(session, roles, now).filter((a) =>
    ["connecting", "thinking", "working", "approval"].includes(a.state),
  );
  const messages = useMemo(
    () => new Map(session.messages.map((m) => [m.id, m])),
    [session.messages],
  );
  return (
    <div className="team-live-status" role="status">
      {current.length > 1 && <strong>{current.length} 位成员正在协作</strong>}
      {current.map((activity) => {
        const message = activity.messageId ? messages.get(activity.messageId) : undefined;
        const at = message?.agentVisibleProgressAt ?? message?.time;
        return (
          <div key={activity.roleId}>
            {activity.name} · {activity.label} · {activity.detail}
            {at !== undefined && (
              <span aria-live="off">
                {" "}
                · {message?.agentVisibleProgressAt !== undefined
                  ? "距上次可见进展"
                  : "本轮已运行"}{" "}
                {Math.max(0, Math.floor((now - at) / 1000))} 秒
              </span>
            )}
          </div>
        );
      })}
      {!current.length && (rateLimit || session.teamRun?.detail || "正在检查可执行分工与前置依赖…")}
    </div>
  );
}

/** Show preparation before the host has published the first assistant turn. */
export function TeamPreparation({ session }: { session?: Session }) {
  const roles = useHub((state) => state.roles);
  const run = conversationTeamRun(session);
  const task =
    run?.tasks.find((t) => t.status === "running") ||
    run?.tasks.find((t) => t.status === "pending");
  const message = session?.messages.find(
    (m) => m.teamRunId === run?.id && m.teamTaskId === task?.id && m.status === "thinking",
  );
  const visible =
    run?.status === "active" &&
    !rateLimitWait(run) &&
    !(
      session?.execution?.kind === "loop" &&
      session.execution.status === "active" &&
      session.execution.nextRun != null
    ) &&
    !message?.blocks.some((b) => ["text", "thought", "tool", "plan"].includes(b.type));
  const [since, setSince] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    setSince(Date.now());
    setNow(Date.now());
    if (!visible) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run?.id, task?.id, visible]);
  if (!visible || !run) return null;
  const name = roles.find((r) => r.id === (task?.roleId || run.coordinatorId))?.name || "负责人";
  return (
    <div className="team-preparation" role="status" aria-live="polite">
      <Loader2 size={16} className="spin" aria-hidden="true" />
      <div>
        <strong>
          {name} · {task ? teamPhases[task.phase] : "准备协作"}
        </strong>
        <p>{task?.title || run.detail || "正在检查成员配置并准备分派任务"}</p>
        <small>尚未收到 Agent 输出，返回内容后会实时展示。</small>
      </div>
      <time aria-live="off">{Math.max(0, Math.floor((now - since) / 1000))} 秒</time>
    </div>
  );
}
