import { useState } from "react";
import { Button, confirmAction } from "@lumo/ui";
import { ArrowRight, FileText, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useHub } from "../lib/store";
import { call, errorText } from "../lib/bridge";
import { saveOnboardingProgress, useOnboarding } from "../lib/onboarding";
import { firstTaskState } from "../lib/first-task-state";
import { recommendedLaunchSelection } from "../lib/launch-selection";
import {
  startFirstTask,
  focusFirstTask,
  verifyFirstTaskArtifact,
  openFirstTaskArtifact,
  useFirstTask,
} from "../lib/first-task";
import "../first-task.less";

export function FirstTaskCard() {
  const { progress, loaded, error: storageError } = useOnboarding();
  const { checking, error: verificationError } = useFirstTask();
  const session = useHub((s) => s.sessions.find((item) => item.id === progress.sampleSessionId));
  const connection = useHub(
    useShallow((s) => {
      const choice = progress.selection || recommendedLaunchSelection(s);
      const agent = s.agents.find((item) => item.id === choice?.agentId);
      return {
        agent: agent?.name || "尚未连接 Agent",
        model:
          s.profiles.find((item) => item.id === choice?.profileId)?.name ||
          choice?.nativeModel ||
          "Agent 默认模型",
        remote: agent?.protocol === "a2a",
      };
    }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (
    !loaded ||
    !progress.startedAt ||
    progress.dismissed ||
    (progress.firstSuccessAt && (!progress.sampleSessionId || progress.artifactOpenedAt))
  )
    return null;
  const state = firstTaskState(progress, session);
  const act = (operation: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    void operation()
      .catch((error) => setError(errorText(error)))
      .finally(() => setBusy(false));
  };
  const connect = () => window.dispatchEvent(new CustomEvent("lumo:onboarding"));
  const dismiss = () => act(() => saveOnboardingProgress({ dismissed: true }));
  const running = state === "running" || state === "approval";
  const description = {
    idle: "用一小段示例文字生成 Markdown 待办清单，体验执行、审批和文件预览。也可以直接输入自己的任务。",
    running: "示例正在执行。你可以在原会话查看进度，或使用会话中的停止按钮。",
    approval: "示例正在等待你的确认，请在原会话处理本次操作。",
    failed: "示例未完成。请查看原会话中的诊断与文件，调整连接后再决定是否重新体验。",
    unconfirmed: "上次示例的发送或执行结果尚未确认。请先查看原会话；引导不会自动重发。",
    missing: "原示例会话已移除。你可以明确选择新建一次示例任务。",
    verify: "已收到执行结果，正在确认文件产物。你也可以主动重新检查。",
    complete: "第一份示例成果已就绪。打开文件，看看 Agent 为你完成了什么。",
  }[state];
  return (
    <section className="first-task-card" aria-label="开始第一项工作">
      <header>
        <FileText size={18} />
        <strong>{state === "complete" ? "查看你的第一份成果" : "开始第一项工作"}</strong>
        <Button
          className="icon-button"
          aria-label="关闭首次任务提示"
          disabled={busy}
          onClick={dismiss}
        >
          <X size={15} />
        </Button>
      </header>
      <p role={running || checking ? "status" : undefined}>
        {checking
          ? "正在检查实际文件与预览内容……"
          : connection.remote && state === "idle"
            ? "已选择远端 Agent，可以直接输入自己的任务。本地文件示例可在连接本地 Agent 后体验。"
            : description}
      </p>
      {(error || storageError || verificationError) && (
        <p className="first-task-error" role="alert">
          {error || storageError || verificationError}
        </p>
      )}
      <div className="first-task-actions">
        {state === "idle" && (
          <>
            {!connection.remote && (
              <Button
                className="primary"
                disabled={busy}
                loading={busy}
                onClick={() => act(() => startFirstTask())}
              >
                体验示例
                <ArrowRight size={14} />
              </Button>
            )}
            <Button className="secondary" disabled={busy} onClick={dismiss}>
              开始自己的任务
            </Button>
          </>
        )}
        {state === "complete" && (
          <>
            <Button className="primary" disabled={busy} onClick={() => act(openFirstTaskArtifact)}>
              打开成果
            </Button>
            <Button
              className="secondary"
              onClick={() =>
                act(() =>
                  call("reveal_workspace_file", {
                    cwd: session?.directory,
                    path: progress.samplePath,
                  }),
                )
              }
            >
              打开所在目录
            </Button>
          </>
        )}
        {progress.sampleSessionId && state !== "missing" && state !== "idle" && (
          <Button
            className="secondary"
            disabled={busy}
            onClick={() => act(async () => focusFirstTask(progress.sampleSessionId!))}
          >
            查看示例会话
          </Button>
        )}
        {state === "verify" && (
          <Button
            className="secondary"
            disabled={busy || checking}
            onClick={() => act(verifyFirstTaskArtifact)}
          >
            重新检查产物
          </Button>
        )}
        {["failed", "unconfirmed", "missing"].includes(state) && (
          <Button
            className="secondary"
            disabled={busy}
            onClick={() =>
              act(async () => {
                if (
                  await confirmAction("将新建一次示例任务，旧记录保留，并使用当前模型额度。", {
                    title: "重新体验",
                    confirmText: "新建示例任务",
                  })
                )
                  await startFirstTask(true);
              })
            }
          >
            重新体验
          </Button>
        )}
        {!running && (
          <Button className="text-button" disabled={busy} onClick={connect}>
            {progress.selection ? "调整连接" : "连接 Agent"}
          </Button>
        )}
      </div>
      {state === "idle" && (
        <small>
          当前连接：{connection.agent} · {connection.model}。点击后使用当前模型额度。
          {!connection.remote && "示例在新的独立会话目录保存，操作需要批准。"}
        </small>
      )}
      {session?.directory && (
        <small className="first-task-location">示例保存目录：{session.directory}</small>
      )}
    </section>
  );
}
