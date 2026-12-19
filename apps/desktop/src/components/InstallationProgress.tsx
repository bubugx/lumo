import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import { Check, Loader2, XCircle } from "lucide-react";
import { call, errorText } from "../lib/bridge";

type Phase =
  | "queued"
  | "downloading"
  | "executing"
  | "verifying"
  | "activating"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "interrupted";
type Task = { id: string; phase: Phase; detail: string; cancelRequested: boolean; logs: string };
const terminal = (phase: Phase) =>
  ["succeeded", "failed", "cancelled", "interrupted"].includes(phase);
const labels: Record<Phase, string> = {
  queued: "等待安装",
  downloading: "正在下载",
  executing: "正在安装",
  verifying: "正在校验",
  activating: "正在切换版本",
  succeeded: "安装完成",
  failed: "安装失败",
  cancelled: "已取消",
  interrupted: "安装中断",
};
/** CLI and plugin strategies expose the same lifecycle without sharing permissions. */
export function InstallationProgress({
  taskId,
  operation = "install",
  inline = false,
  onComplete,
}: {
  taskId: string;
  operation?: "install" | "update";
  inline?: boolean;
  onComplete?: () => void;
}) {
  const [task, setTask] = useState<Task>();
  const [error, setError] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const completed = useRef(onComplete);
  completed.current = onComplete;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    setTask(undefined);
    setError("");
    setCancelling(false);
    const refresh = async () => {
      let done = false;
      try {
        const next = await call<Task | null>("installation_task", { taskId });
        if (!live) return;
        if (next) {
          setTask(next);
          done = terminal(next.phase);
          if (done) completed.current?.();
        }
        setError("");
      } catch (error) {
        if (live) setError(errorText(error));
      }
      if (live && !done) timer = setTimeout(() => void refresh(), 800);
    };
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [taskId]);
  const cancel = async () => {
    setCancelling(true);
    setError("");
    try {
      setTask(await call<Task>("cancel_installation", { taskId }));
    } catch (error) {
      setError(errorText(error));
      setCancelling(false);
    }
  };
  const done = task && terminal(task.phase);
  return (
    <section
      className={`installation-progress${inline ? " installation-progress-inline" : ""}`}
      aria-label="安装进度"
    >
      <div className="installation-progress-heading">
        <span role="status" aria-live="polite">
          {done ? (
            task.phase === "succeeded" ? (
              <Check size={15} />
            ) : (
              <XCircle size={15} />
            )
          ) : (
            <Loader2 size={15} className="spin" />
          )}
          {(task ? labels[task.phase] : "正在准备安装").replaceAll(
            "安装",
            operation === "update" ? "更新" : "安装",
          )}
        </span>
        {!done && (
          <UiButton
            className={inline ? "secondary" : "text-button"}
            disabled={!task || cancelling || task.cancelRequested || task.phase === "activating"}
            onClick={() => void cancel()}
          >
            {cancelling || task?.cancelRequested
              ? "正在取消"
              : operation === "update"
                ? "取消更新"
                : "取消安装"}
          </UiButton>
        )}
      </div>
      {task?.detail && (!inline || task.phase === "failed" || task.phase === "interrupted") && (
        <p title={task.detail}>{task.detail}</p>
      )}
      {task?.logs &&
        (inline ? (
          <pre aria-label="安装日志" tabIndex={0}>
            {task.logs}
          </pre>
        ) : (
          <details>
            <summary>安装日志</summary>
            <pre>{task.logs}</pre>
          </details>
        ))}
      {error && <MessageFeedback>{error}</MessageFeedback>}
    </section>
  );
}
