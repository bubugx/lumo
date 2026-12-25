import { create } from "zustand";
import { call, desktop, errorText, uid } from "./bridge";
import { useHub, patchSession } from "./store";
import { loadOnboardingProgress, saveOnboardingProgress, useOnboarding } from "./onboarding";
import {
  canStartLaunch,
  inspectLaunchSelection,
  recommendedLaunchSelection,
} from "./launch-selection";
import {
  completedFirstTask,
  FIRST_TASK_FILENAME,
  FIRST_TASK_PROMPT,
  firstTaskState,
} from "./first-task-state";
import { runMessageArtifacts } from "./message-artifacts";
import { openArtifact } from "./file-preview";
import { sameArtifactPath } from "./session-artifacts";

export const useFirstTask = create(() => ({ checking: false, error: "" }));
let starting: Promise<string> | undefined;
let verifying: Promise<void> | undefined;

export function focusFirstTask(id: string) {
  const hub = useHub.getState();
  if (!hub.sessions.some((item) => item.id === id))
    throw Error("示例会话已移除，可明确选择重新体验。");
  hub.update({ activeSession: id, activeWorkspace: "", page: "workbench" });
}

/** A saved reservation is never replayed, even if its dispatch result is unknown. */
export function startFirstTask(fresh = false): Promise<string> {
  if (starting) return starting;
  starting = (async () => {
    useFirstTask.setState({ error: "" });
    await loadOnboardingProgress();
    const { progress, error } = useOnboarding.getState();
    if (error) throw Error(error);
    const hub = useHub.getState();
    if (progress.sampleSessionId && !fresh) {
      focusFirstTask(progress.sampleSessionId);
      return progress.sampleSessionId;
    }
    const previous = hub.sessions.find((s) => s.id === progress.sampleSessionId);
    if (fresh && previous && ["thinking", "approval"].includes(previous.status))
      throw Error("请先结束正在执行的示例任务。");
    const choice = progress.selection || recommendedLaunchSelection(hub);
    if (!choice) throw Error("请先连接一个 Agent。");
    if (hub.agents.find((item) => item.id === choice.agentId)?.protocol === "a2a")
      throw Error("文件示例需要本地 Agent。你可以直接开始自己的远端任务，或调整连接。");
    const status = inspectLaunchSelection(hub, choice);
    if (!canStartLaunch(status)) throw Error(status.reason);
    const id = uid();
    const session = hub.newSession("single", "", { id, selection: choice, activate: false });
    if (!session) throw Error("无法创建示例会话。");
    const directory = await call<string>("session_directory", { id });
    patchSession(id, (session) => ({
      ...session,
      directory,
      name: "第一次体验 Lumo",
      renamed: true,
      titleStatus: "generated",
      permissionMode: "ask",
    }));
    await useHub.getState().save();
    await saveOnboardingProgress({
      step: "task",
      dismissed: false,
      startedAt: progress.startedAt || Date.now(),
      sampleSessionId: id,
      sampleRunId: undefined,
      samplePath: undefined,
      sampleCompletedAt: undefined,
      artifactOpenedAt: undefined,
    });
    focusFirstTask(id);
    await useHub.getState().send(FIRST_TASK_PROMPT, [], { sessionId: id });
    return id;
  })().finally(() => {
    starting = undefined;
  });
  return starting;
}

export function verifyFirstTaskArtifact(): Promise<void> {
  if (verifying) return verifying;
  verifying = (async () => {
    const { progress } = useOnboarding.getState();
    const session = useHub.getState().sessions.find((item) => item.id === progress.sampleSessionId);
    if (!session) throw Error("示例会话已移除。");
    const runId =
      progress.sampleRunId ||
      session.messages.find((m) => m.role === "assistant" && m.runId)?.runId;
    const message = runId ? completedFirstTask(session, progress.startedAt || 0, runId) : undefined;
    if (!message?.runId || !session.directory)
      throw Error("尚未确认示例执行完成，请先查看执行记录。");
    useFirstTask.setState({ checking: true, error: "" });
    const paths = (runMessageArtifacts(message, session, session.directory) || []).map(
      (item) => item.path,
    );
    const entries = await call<{ path: string }[]>("list_session_artifacts", {
      cwd: session.directory,
      sessionId: session.id,
      runId: message.runId,
      paths,
    });
    const file = entries.find(
      (item) => item.path.replaceAll("\\", "/").split("/").at(-1) === FIRST_TASK_FILENAME,
    );
    if (!file) throw Error("已收到回复，但尚未找到示例文件。请检查执行记录，或重新检查产物。");
    const text = await call<string>("read_preview_file", {
      cwd: session.directory,
      path: file.path,
    });
    if (!text.trim()) throw Error("示例文件为空，请检查执行记录。");
    const current = useOnboarding.getState().progress;
    if (
      current.sampleSessionId !== session.id ||
      (current.sampleRunId && current.sampleRunId !== message.runId)
    )
      return;
    await saveOnboardingProgress({
      step: "done",
      sampleRunId: message.runId,
      samplePath: file.path,
      sampleCompletedAt: Date.now(),
      firstSuccessAt: progress.firstSuccessAt || Date.now(),
    });
  })()
    .catch((error) => {
      useFirstTask.setState({ error: errorText(error) });
      throw error;
    })
    .finally(() => {
      useFirstTask.setState({ checking: false });
      verifying = undefined;
    });
  return verifying;
}

export async function openFirstTaskArtifact() {
  const { progress } = useOnboarding.getState();
  const session = useHub.getState().sessions.find((item) => item.id === progress.sampleSessionId);
  if (!session?.directory || !progress.samplePath || !progress.sampleCompletedAt)
    throw Error("请先确认示例成果。");
  await call("read_preview_file", { cwd: session.directory, path: progress.samplePath });
  focusFirstTask(session.id);
  openArtifact(progress.samplePath, false, session.id);
}

export function watchFirstTaskProgress() {
  let stopped = false,
    queued = false,
    working = false;
  const tried = new Set<string>();
  let preview: { sessionId?: string; path: string; cwd: string } | undefined;
  let recordingOpen = false;
  const recordOpen = () => {
    const p = useOnboarding.getState().progress;
    if (
      !recordingOpen &&
      preview &&
      preview.sessionId === p.sampleSessionId &&
      p.sampleCompletedAt &&
      p.samplePath &&
      !p.artifactOpenedAt &&
      sameArtifactPath(preview.path, p.samplePath, preview.cwd)
    ) {
      recordingOpen = true;
      void saveOnboardingProgress({ artifactOpenedAt: Date.now() })
        .catch((error) => useFirstTask.setState({ error: errorText(error) }))
        .finally(() => {
          recordingOpen = false;
        });
    }
  };
  const check = async () => {
    queued = false;
    if (stopped || working || !desktop) return;
    const { progress, loaded, error } = useOnboarding.getState();
    if (!loaded || error || !progress.startedAt) return;
    working = true;
    try {
      const sessions = useHub.getState().sessions;
      if (
        !progress.firstSuccessAt &&
        sessions.some(
          (s) => s.id !== progress.sampleSessionId && completedFirstTask(s, progress.startedAt!),
        )
      )
        await saveOnboardingProgress({ firstSuccessAt: Date.now(), step: "done" });
      const sample = sessions.find((s) => s.id === progress.sampleSessionId);
      if (sample && !progress.sampleRunId) {
        const run = sample.messages.find((m) => m.role === "assistant" && m.runId);
        if (run?.runId) await saveOnboardingProgress({ sampleRunId: run.runId });
      }
      const boundProgress = useOnboarding.getState().progress;
      const result =
        sample && completedFirstTask(sample, progress.startedAt, boundProgress.sampleRunId);
      const key = result?.runId && `${sample!.id}/${result.runId}`;
      if (sample && key && !tried.has(key) && firstTaskState(boundProgress, sample) === "verify") {
        tried.add(key);
        await verifyFirstTaskArtifact();
      }
    } catch (error) {
      useFirstTask.setState({ error: errorText(error) });
    } finally {
      working = false;
      recordOpen();
      if (queued) {
        queued = false;
        schedule();
      }
    }
  };
  const schedule = () => {
    if (working) {
      queued = true;
      return;
    }
    if (!queued && !stopped) {
      queued = true;
      queueMicrotask(() => void check());
    }
  };
  const offHub = useHub.subscribe((state, previous) => {
    if (state.sessions !== previous.sessions) schedule();
  });
  const offProgress = useOnboarding.subscribe(schedule);
  const opened = (event: Event) => {
    const { sessionId, path, cwd } = (
      event as CustomEvent<{ sessionId?: string; path: string; cwd: string }>
    ).detail;
    if (typeof path !== "string" || typeof cwd !== "string") return;
    preview = { sessionId, path, cwd };
    recordOpen();
  };
  window.addEventListener("lumo:file-preview-ready", opened);
  schedule();
  return () => {
    stopped = true;
    offHub();
    offProgress();
    window.removeEventListener("lumo:file-preview-ready", opened);
  };
}
