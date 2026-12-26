import { t as translate } from "../lib/i18n";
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
        agent: agent?.name || translate("尚未连接 Agent", "No agent connected"),
        model:
          s.profiles.find((item) => item.id === choice?.profileId)?.name ||
          choice?.nativeModel ||
          translate("Agent 默认模型", "Schedules Agent default model"),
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
    idle: translate(
      "用一小段示例文字生成 Markdown 待办清单，体验执行、审批和文件预览。也可以直接输入自己的任务。",
      "Generate a Markdown checklist from a short sample to try running a task, approving actions, and previewing a file. You can also enter your own task.",
    ),
    running: translate(
      "示例正在执行。你可以在原会话查看进度，或使用会话中的停止按钮。",
      "The example is running. Open its session to check progress or stop the run.",
    ),
    approval: translate(
      "示例正在等待你的确认，请在原会话处理本次操作。",
      "The example is waiting for your approval. Open its session to review the action.",
    ),
    failed: translate(
      "示例未完成。请查看原会话中的诊断与文件，调整连接后再决定是否重新体验。",
      "The example did not finish. Review the diagnostics and files in its session, then adjust the connection before trying again.",
    ),
    unconfirmed: translate(
      "上次示例的发送或执行结果尚未确认。请先查看原会话；引导不会自动重发。",
      "The previous example's delivery or run result is unconfirmed. Check its session before sending it again.",
    ),
    missing: translate(
      "原示例会话已移除。你可以明确选择新建一次示例任务。",
      "The original example session was removed. You can start a new example task.",
    ),
    verify: translate(
      "已收到执行结果，正在确认文件产物。你也可以主动重新检查。",
      "The run result arrived. Lumo is checking the output file. You can also check it again now.",
    ),
    complete: translate(
      "第一份示例成果已就绪。打开文件，看看 Agent 为你完成了什么。",
      "Your first example output is ready. Open the file to see what the agent produced.",
    ),
  }[state];
  return (
    <section
      className="first-task-card"
      aria-label={translate("开始第一项工作", "Start your first task")}
    >
      <header>
        <FileText size={18} />
        <strong>
          {state === "complete"
            ? translate("查看你的第一份成果", "View your first result")
            : translate("开始第一项工作", "Start your first task")}
        </strong>
        <Button
          className="icon-button"
          aria-label={translate("关闭首次任务提示", "Dismiss the first-task prompt")}
          disabled={busy}
          onClick={dismiss}
        >
          <X size={15} />
        </Button>
      </header>
      <p role={running || checking ? "status" : undefined}>
        {checking
          ? translate("正在检查实际文件与预览内容……", "Checking the output file and its preview…")
          : connection.remote && state === "idle"
            ? translate(
                "已选择远端 Agent，可以直接输入自己的任务。本地文件示例可在连接本地 Agent 后体验。",
                "A remote agent is selected. Enter your own task, or connect a local agent to try the file example.",
              )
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
                {translate("体验示例", "Try the example")}
                <ArrowRight size={14} />
              </Button>
            )}
            <Button className="secondary" disabled={busy} onClick={dismiss}>
              {translate("开始自己的任务", "Start your own task")}
            </Button>
          </>
        )}
        {state === "complete" && (
          <>
            <Button className="primary" disabled={busy} onClick={() => act(openFirstTaskArtifact)}>
              {translate("打开成果", "Open output")}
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
              {translate("打开所在目录", "Open containing folder")}
            </Button>
          </>
        )}
        {progress.sampleSessionId && state !== "missing" && state !== "idle" && (
          <Button
            className="secondary"
            disabled={busy}
            onClick={() => act(async () => focusFirstTask(progress.sampleSessionId!))}
          >
            {translate("查看示例会话", "View example session")}
          </Button>
        )}
        {state === "verify" && (
          <Button
            className="secondary"
            disabled={busy || checking}
            onClick={() => act(verifyFirstTaskArtifact)}
          >
            {translate("重新检查产物", "Recheck output")}
          </Button>
        )}
        {["failed", "unconfirmed", "missing"].includes(state) && (
          <Button
            className="secondary"
            disabled={busy}
            onClick={() =>
              act(async () => {
                if (
                  await confirmAction(
                    translate(
                      "将新建一次示例任务，旧记录保留，并使用当前模型额度。",
                      "A new example task will use your current model quota. Previous records will be kept.",
                    ),
                    {
                      title: translate("重新体验", "Try again"),
                      confirmText: translate("新建示例任务", "New example task"),
                    },
                  )
                )
                  await startFirstTask(true);
              })
            }
          >
            {translate("重新体验", "Try again")}
          </Button>
        )}
        {!running && (
          <Button className="text-button" disabled={busy} onClick={connect}>
            {progress.selection
              ? translate("调整连接", "Adjust connection")
              : translate("连接 Agent", "Connect an agent")}
          </Button>
        )}
      </div>
      {state === "idle" && (
        <small>
          {translate("当前连接：", "Current connection: ")}
          {connection.agent} · {connection.model}
          {translate(
            "。点击后使用当前模型额度。",
            ". Running the example uses your current model quota.",
          )}
          {!connection.remote &&
            translate(
              "示例在新的独立会话目录保存，操作需要批准。",
              "The example is saved in a new session folder and requires approval.",
            )}
        </small>
      )}
      {session?.directory && (
        <small className="first-task-location">
          {translate("示例保存目录：", "Example output folder: ")}
          {session.directory}
        </small>
      )}
    </section>
  );
}
