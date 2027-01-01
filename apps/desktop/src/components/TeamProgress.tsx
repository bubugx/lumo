import { t as translate } from "../lib/i18n";
import { useRef, useState } from "react";
import { teamPhaseLabel, teamRunLabel } from "../lib/team-workflow";
import { useHub } from "../lib/store";
import { Button as UiButton } from "@lumo/ui";
import { Check, CircleAlert, Loader2, Pause, Play, Workflow } from "lucide-react";
import type { Session, TeamRun } from "../lib/types";
import { conversationTeamRun } from "../lib/team-governance";
import "../team-status.less";
import { openTeamConsole } from "../lib/collaboration-actions";
import { errorText } from "../lib/bridge";

function rateLimitWait(run?: TeamRun) {
  if (!run || run.tasks.some((task) => task.status === "running")) return;
  return run.tasks.find(
    (task) => task.status === "pending" && task.waitingReason?.startsWith("模型服务限流"),
  )?.waitingReason;
}

/** Execution status and controls remain available without a visualization plugin. */
export function TeamProgress({ session }: { session?: Session }) {
  const controlling = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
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
    ? translate("等待下一轮", "Waiting for the next run")
    : rateLimit
      ? translate("等待模型恢复", "Waiting for model availability")
      : active && current
        ? teamPhaseLabel(current.phase)
        : teamRunLabel(run.status);
  const action = active ? "pause" : "resume";
  const controlLabel = active
    ? translate("暂停协作", "Pause collaboration")
    : run.status === "error"
      ? translate("重新执行协作", "Retry collaboration")
      : translate("继续协作", "Resume collaboration");
  const changeStatus = async () => {
    if (controlling.current.has(session.id)) return;
    controlling.current.add(session.id);
    setPending(new Set(controlling.current));
    try {
      await useHub.getState().controlTeam(session.id, action);
    } catch (error) {
      useHub.getState().notify(errorText(error));
    } finally {
      controlling.current.delete(session.id);
      setPending(new Set(controlling.current));
    }
  };
  return (
    <div className="team-workflow" data-team-state={run.status}>
      <div className="team-progress-bar">
        <div className="team-progress-summary" role="status">
          <span className="team-progress-icon" aria-hidden="true">
            {run.status === "error" || run.status === "waiting" ? (
              <CircleAlert size={16} />
            ) : run.status === "complete" ? (
              <Check size={16} />
            ) : active && !awaitingNextRun && !rateLimit ? (
              <Loader2 size={16} className="spin" />
            ) : (
              <Workflow size={16} />
            )}
          </span>
          <div className="team-progress-copy">
            <div className="team-progress-heading">
              <strong>{translate("团队协作", "Team collaboration")}</strong>
              <span className="team-progress-state">{label}</span>
            </div>
            <div className="team-progress-meta">
              {tasks.length > 0 && (
                <span className="team-progress-track" aria-hidden="true">
                  <span style={{ width: `${(100 * completed) / tasks.length}%` }} />
                </span>
              )}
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
                  ? translate(
                      "已完成 {0} / {1} 项任务",
                      "{0} of {1} tasks complete",
                      completed,
                      tasks.length,
                    )
                  : translate("尚未派工", "No tasks assigned yet")}
              </span>
              {active && running > 0 && (
                <span>{translate("{0} 项执行中", "{0} running", running)}</span>
              )}
            </div>
          </div>
        </div>
        <div className="team-progress-actions">
          <UiButton
            type="button"
            className="text-button"
            onClick={() => openTeamConsole(useHub.getState(), session.id)}
          >
            {translate("查看协作", "View collaboration")}
          </UiButton>
          {run.status !== "complete" && (
            <UiButton
              type="button"
              className="icon-button team-progress-control"
              aria-label={controlLabel}
              title={controlLabel}
              loading={pending.has(session.id)}
              onClick={() => void changeStatus()}
            >
              {active ? (
                <Pause size={15} aria-hidden="true" />
              ) : (
                <Play size={15} aria-hidden="true" />
              )}
            </UiButton>
          )}
        </div>
      </div>
    </div>
  );
}
