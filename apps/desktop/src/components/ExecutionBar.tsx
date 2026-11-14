import { Button as UiButton, Input as UiInput, Textarea as UiTextarea } from "@lumo/ui";
import { useEffect, useState } from "react";
import {
  CircleCheck,
  CirclePause,
  Infinity,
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
  return `${seconds >= 3600 ? `${Math.floor(seconds / 3600)}小时 ` : ""}${seconds >= 60 ? `${Math.floor(seconds / 60) % 60}分 ` : ""}${seconds % 60}秒`;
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
    active: task.kind === "goal" ? "进行中的目标" : "循环任务",
    paused: "已暂停",
    complete: "目标已完成",
    blocked: "等待处理",
    error: "执行失败",
  };
  const Icon =
    task.status === "complete"
      ? CircleCheck
      : task.status === "paused"
        ? CirclePause
        : task.kind === "goal"
          ? Target
          : Infinity;
  return (
    <div
      className={`execution-mode-bar ${task.status}`}
      aria-label={`${task.kind === "goal" ? "目标" : "循环"}执行状态`}
    >
      <Popover
        label="持续任务详情"
        trigger={
          <UiButton
            type="button"
            className="execution-mode-summary"
            title={task.objective}
          >
            <Icon size={15} />
            <strong>{labels[task.status]}</strong>
            <span>{task.objective}</span>
          </UiButton>
        }
      >
        <div className="popover-heading">
          {task.kind === "goal" ? "当前目标" : "循环任务"}
        </div>
        <p className="execution-objective">{task.objective}</p>
        <p className="popover-footnote">
          已执行 {task.iterations} 次 · 耗时 {duration(executionElapsed(task))}
          {task.tokensUsed
            ? ` · 用量 ${task.tokensUsed.toLocaleString()}`
            : ""}
        </p>
        {task.detail && <p className="popover-footnote">{task.detail}</p>}
      </Popover>
      <small>
        {task.nextRun
          ? `${Math.max(0, Math.ceil((task.nextRun - Date.now()) / 1000))}秒后执行`
          : duration(executionElapsed(task))}
      </small>
      {task.status !== "complete" && (
        <UiButton
          type="button"
          className="icon-button"
          title={task.status === "active" ? "暂停任务" : "继续任务"}
          aria-label={
            task.status === "active" ? "暂停持续任务" : "继续持续任务"
          }
          onClick={() =>
            void useHub
              .getState()
              .controlExecution(
                session.id,
                task.status === "active" ? "pause" : "resume",
              )
          }
        >
          {task.status === "active" ? <Pause size={13} /> : <Play size={13} />}
        </UiButton>
      )}
      <UiButton
        type="button"
        className="icon-button"
        title="结束并移除持续任务"
        aria-label="结束持续任务"
        onClick={() =>
          void useHub.getState().controlExecution(session.id, "clear")
        }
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
      title={kind === "goal" ? "设定一个目标" : "创建循环任务"}
      onClose={onClose}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (objective.trim())
            onStart(
              `/${kind} ${kind === "loop" ? `${interval}m ` : ""}${objective.trim()}`,
            );
        }}
      >
        <label>
          {kind === "goal" ? "希望 Agent 完成什么？" : "每次需要执行什么？"}
          <UiTextarea
            autoFocus
            required
            maxLength={100000}
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            placeholder={
              kind === "goal"
                ? "例如：完成登录模块并运行相关测试"
                : "例如：检查构建状态，有变化时整理结果"
            }
          />
        </label>
        {kind === "loop" && (
          <label>
            执行间隔（分钟）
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
            ? "持续推进至完成、需要你处理或手动暂停。"
            : "立即执行一次，之后按间隔执行；可随时暂停。应用退出后暂停。"}
        </p>
        <div className="modal-actions">
          <UiButton type="button" className="secondary" onClick={onClose}>
            取消
          </UiButton>
          <UiButton
            type="submit"
            className="primary"
            disabled={!objective.trim()}
          >
            开始{kind === "goal" ? "目标" : "循环"}
          </UiButton>
        </div>
      </form>
    </Modal>
  );
}
