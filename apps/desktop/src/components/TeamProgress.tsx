import { t as translate } from "../lib/i18n";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { teamActivities } from "../lib/team-activity";
import { teamPhases } from "../lib/team-workflow";
import { useHub } from "../lib/store";
import { Button as UiButton } from "@lumo/ui";
import { ArrowUpRight, Check, Loader2, Workflow, Pause, Play } from "lucide-react";
import { teamRunLabels } from "../lib/team-workflow";
import type { Role, Session, TeamRun } from "../lib/types";
import { conversationTeamRun } from "../lib/team-governance";
import "../team-status.less";
import { navigateCollaboration, openTeamConsole } from "../lib/collaboration-actions";
import { patchSession } from "../lib/store";
import { collaborationDeviceTasks, collaborationRequests } from "../lib/collaboration-data";
import { deviceCoordinator } from "../lib/devices";
import { errorText } from "../lib/bridge";

const deviceRuns = () => deviceCoordinator.runs;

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
  if (!session) return null;
  if (!run)
    return session.status === "approval" || session.deviceTargets?.length ? (
      <TeamAttention session={session} roles={roles} />
    ) : null;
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
    ? translate("等待下一轮", "Waiting for the next run")
    : rateLimit
      ? translate("等待模型恢复", "Waiting for model availability")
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
        <strong>{translate("团队协作", "Team collaboration")}</strong>
        <span>{label}</span>
        <span
          className="team-progress-count"
          title={
            run.concurrency?.mode === "custom"
              ? translate(
                  "本轮并发上限为 {0} 项",
                  "This run allows up to {0} concurrent tasks",
                  run.concurrency.limit,
                )
              : undefined
          }
        >
          {tasks.length
            ? translate("已完成 {0} / {1}", "{0} of {1} complete", completed, tasks.length)
            : translate("尚未派工", "No tasks assigned yet")}
          {active &&
            running > 0 &&
            translate(" · {0} 项执行中", " • {0} under implementation", running)}
        </span>
      </div>
      <UiButton
        type="button"
        className="plain team-progress-open"
        onClick={() => openTeamConsole(useHub.getState())}
      >
        {translate("查看协作", "View Collaboration")}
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
        {session.collaborationView === "summary"
          ? translate("完整记录", "Full Record")
          : translate("协作摘要", "Summary of collaboration")}
      </UiButton>
      {run.status !== "complete" && (
        <UiButton
          type="button"
          className="team-progress-control"
          aria-label={
            run.status === "active"
              ? translate("暂停协作", "Pause Collaboration")
              : translate("重新执行协作", "Re-run collaborative progress.")
          }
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
      <TeamAttention session={session} roles={roles} />
      {active && !awaitingNextRun && (
        <TeamLiveStatus session={session} roles={roles} rateLimit={rateLimit} />
      )}
    </div>
  );
}

function TeamAttention({ session, roles }: { session: Session; roles: Role[] }) {
  const runs = useSyncExternalStore(deviceCoordinator.subscribe, deviceRuns, deviceRuns);
  const pending = collaborationRequests(
    session,
    roles,
    collaborationDeviceTasks(session, runs),
  ).filter(
    (request) =>
      request.kind !== "reconcile" &&
      (session.mode === "team" || (request.roleId && !request.roleId.startsWith("device:"))),
  );
  if (!pending.length) return null;
  return (
    <section className="team-attention" aria-label={translate("需要我处理", "Needs my attention")}>
      <strong role="status">
        {translate("需要我处理 · {0} 项", "Needs my attention · {0}", pending.length)}
      </strong>
      <ul>
        {pending.map((request) => (
          <li key={request.id}>
            <span>
              <b>{request.title}</b>
              <small>
                {[request.roleName, request.taskTitle, request.deviceName]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </span>
            <UiButton
              type="button"
              className="plain team-progress-open"
              aria-label={translate(
                "前往处理 · {0}",
                "Open to respond · {0}",
                [request.title, request.roleName, request.taskTitle].filter(Boolean).join(" · "),
              )}
              onClick={() => {
                const hub = useHub.getState();
                if (hub.activeSession !== session.id) return;
                void navigateCollaboration(hub, {
                  action: "focus",
                  requestId: request.id,
                  taskId: request.taskId,
                  attemptId: request.attemptId,
                }).catch((error) => hub.notify(errorText(error)));
              }}
            >
              {translate("前往处理", "Open to respond")}
              <ArrowUpRight size={12} aria-hidden="true" />
            </UiButton>
          </li>
        ))}
      </ul>
    </section>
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
      {current.length > 1 && (
        <strong>
          {current.length}
          {translate(" 位成员正在协作", " One of the members is collaborating.")}
        </strong>
      )}
      {current.map((activity) => {
        const message = activity.messageId ? messages.get(activity.messageId) : undefined;
        const at = message?.agentVisibleProgressAt ?? message?.time;
        return (
          <div key={activity.roleId}>
            {activity.name} · {activity.label} · {activity.detail}
            {at !== undefined && (
              <span aria-live="off">
                {" "}
                ·{" "}
                {message?.agentVisibleProgressAt !== undefined
                  ? translate("距上次可见进展", "Since last visible progress")
                  : translate("本轮已运行", "Tasks run this round")}{" "}
                {Math.max(0, Math.floor((now - at) / 1000))}
                {translate(" 秒", " sec")}
              </span>
            )}
          </div>
        );
      })}
      {!current.length &&
        (rateLimit ||
          session.teamRun?.detail ||
          translate(
            "正在检查可执行分工与前置依赖…",
            "Checking executable division of duties and predependency...",
          ))}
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
  const name =
    roles.find((r) => r.id === (task?.roleId || run.coordinatorId))?.name ||
    translate("负责人", "Officer in Charge");
  return (
    <div className="team-preparation" role="status" aria-live="polite">
      <Loader2 size={16} className="spin" aria-hidden="true" />
      <div>
        <strong>
          {name} ·{" "}
          {task ? teamPhases[task.phase] : translate("准备协作", "Prepare to collaborate.")}
        </strong>
        <p>
          {task?.title ||
            run.detail ||
            translate(
              "正在检查成员配置并准备分派任务",
              "Checking member configurations and preparing to dispatch tasks.",
            )}
        </p>
        <small>
          {translate(
            "尚未收到 Agent 输出，返回内容后会实时展示。",
            "No Agent output has been received yet. After returning the content, it will be displayed in real-time.",
          )}
        </small>
      </div>
      <time aria-live="off">
        {Math.max(0, Math.floor((now - since) / 1000))}
        {translate(" 秒", " sec")}
      </time>
    </div>
  );
}
