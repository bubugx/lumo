import { getLocale, t as translate } from "../lib/i18n";
import { Button as UiButton, Input as UiInput, Textarea as UiTextarea } from "@lumo/ui";
import { useEffect, useState } from "react";
import {
  CircleCheck,
  CirclePause,
  Infinity as InfinityIcon,
  Pause,
  Play,
  Target,
  X,
} from "lucide-react";
import { useHub } from "../lib/store";
import { executionElapsed } from "../lib/execution";
import type { Session } from "../lib/types";
import { Popover } from "./Popover";
import { Modal } from "./Modal";
function duration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return translate(
    "{0}{1}{2}秒",
    "{0} {1} {2} seconds",
    seconds >= 3600 ? translate("{0}小时 ", "{0} hours ", Math.floor(seconds / 3600)) : "",
    seconds >= 60 ? translate("{0}分 ", "{0} minutes ", Math.floor(seconds / 60) % 60) : "",
    seconds % 60,
  );
}
export function ExecutionBar({ session }: { session?: Session }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const task = session?.execution;
  if (!task || !session) return null;
  const labels = {
    active:
      task.kind === "goal"
        ? translate("进行中的目标", "Ongoing objectives")
        : translate("循环任务", "Loop Tasks"),
    paused: translate("已暂停", "Execution Paused"),
    complete: translate("目标已完成", "Target completed"),
    blocked: translate("等待处理", "Pending processing"),
    error: translate("执行失败", "Execution Failed"),
  };
  const Icon =
    task.status === "complete"
      ? CircleCheck
      : task.status === "paused"
        ? CirclePause
        : task.kind === "goal"
          ? Target
          : InfinityIcon;
  return (
    <div
      className={`execution-mode-bar ${task.status}`}
      aria-label={translate(
        "{0}执行状态",
        "{0} Implementation Status",
        task.kind === "goal" ? translate("目标", "Objective") : translate("循环", "Cycle"),
      )}
    >
      <Popover
        label={translate("持续任务详情", "Details of ongoing missions")}
        trigger={
          <UiButton type="button" className="execution-mode-summary" title={task.objective}>
            <Icon size={15} />
            <strong>{labels[task.status]}</strong>
            <span>{task.objective}</span>
          </UiButton>
        }
      >
        <div className="popover-heading">
          {task.kind === "goal"
            ? translate("当前目标", "Current objective")
            : translate("循环任务", "Loop Tasks")}
        </div>
        <p className="execution-objective">{task.objective}</p>
        <p className="popover-footnote">
          {translate("已执行 ", "Implemented ")}
          {task.iterations}
          {translate(" 次 · 耗时 ", " :: Time-consuming ")}
          {duration(executionElapsed(task))}
          {task.tokensUsed
            ? translate(" · 用量 {0}", " :: Usage {0}", task.tokensUsed.toLocaleString(getLocale()))
            : ""}
        </p>
        {task.detail && <p className="popover-footnote">{task.detail}</p>}
      </Popover>
      <small>
        {task.nextRun
          ? translate(
              "{0}秒后执行",
              "{0} second execution",
              Math.max(0, Math.ceil((task.nextRun - Date.now()) / 1000)),
            )
          : duration(executionElapsed(task))}
      </small>
      {task.status !== "complete" && (
        <UiButton
          type="button"
          className="icon-button"
          title={
            task.status === "active"
              ? translate("暂停任务", "Pause the task")
              : translate("继续任务", "Continue the mission.")
          }
          aria-label={
            task.status === "active"
              ? translate("暂停持续任务", "Suspension of ongoing assignment")
              : translate("继续持续任务", "Continue the mission.")
          }
          onClick={() =>
            void useHub
              .getState()
              .controlExecution(session.id, task.status === "active" ? "pause" : "resume")
          }
        >
          {task.status === "active" ? <Pause size={13} /> : <Play size={13} />}
        </UiButton>
      )}
      <UiButton
        type="button"
        className="icon-button"
        title={translate("结束并移除持续任务", "End & Remove Ongoing Task")}
        aria-label={translate("结束持续任务", "End of ongoing mission")}
        onClick={() => void useHub.getState().controlExecution(session.id, "clear")}
      >
        <X size={14} />
      </UiButton>
    </div>
  );
}
export function ExecutionForm({
  kind,
  onStart,
  onClose,
}: {
  kind: "goal" | "loop";
  onStart: (command: string) => void;
  onClose: () => void;
}) {
  const [objective, setObjective] = useState("");
  const [interval, setIntervalValue] = useState(5);
  return (
    <Modal
      title={
        kind === "goal"
          ? translate("设定一个目标", "Set a goal.")
          : translate("创建循环任务", "Create Recycle Tasks")
      }
      onClose={onClose}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (objective.trim())
            onStart(`/${kind} ${kind === "loop" ? `${interval}m ` : ""}${objective.trim()}`);
        }}
      >
        <label>
          {kind === "goal"
            ? translate("希望 Agent 完成什么？", "ExecutionBar · What do you want the agent to complete?")
            : translate("每次需要执行什么？", "What do you need to do every time?")}
          <UiTextarea
            autoFocus
            required
            maxLength={100000}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder={
              kind === "goal"
                ? translate(
                    "例如：完成登录模块并运行相关测试",
                    "ExecutionBar · For example: complete the login module and run related tests.",
                  )
                : translate(
                    "例如：检查构建状态，有变化时整理结果",
                    "For example, check the build state and organize results when changes occur",
                  )
            }
          />
        </label>
        {kind === "loop" && (
          <label>
            {translate("执行间隔（分钟）", "Implementation interval (minutes)")}
            <UiInput
              type="number"
              min={1}
              max={1440}
              value={interval}
              required
              onChange={(e) => setIntervalValue(Number(e.target.value))}
            />
          </label>
        )}
        <p className="form-hint">
          {kind === "goal"
            ? translate(
                "持续推进至完成、需要你处理或手动暂停。",
                "Keep moving to completion, you need to handle it or a manual pause.",
              )
            : translate(
                "立即执行一次，之后按间隔执行；可随时暂停。应用退出后暂停。",
                "It is immediately carried out once and thereafter at intervals; it may be suspended at any time.",
              )}
        </p>
        <div className="modal-actions">
          <UiButton type="button" className="secondary" onClick={onClose}>
            {translate("取消", "Cancel")}
          </UiButton>
          <UiButton type="submit" className="primary" disabled={!objective.trim()}>
            {translate("开始", "Start ")}
            {kind === "goal" ? translate("目标", "Objective") : translate("循环", "Cycle")}
          </UiButton>
        </div>
      </form>
    </Modal>
  );
}
