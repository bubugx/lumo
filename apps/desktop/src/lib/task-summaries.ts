import { t } from "./i18n";
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { message } from "@lumo/ui";
import type { TaskSummaryJob } from "@lumo/protocol/task-inbox";
import { call, desktop, errorText, uid } from "./bridge";
import { syncHostProjection, useHub } from "./store";
import type { Session } from "./types";

export type TaskSummaryEntry = TaskSummaryJob & {
  title: string;
  instruction: string;
  linked: boolean;
  manual: boolean;
};
export const summaryRunning = (job: TaskSummaryJob) =>
  !["ready", "error", "cancelled"].includes(job.phase);
export const summaryPhases = {
  get queued() {
    return t("等待整理", "Queued");
  },
  get preparing() {
    return t("正在准备会话资料", "Preparing chat context");
  },
  get connecting() {
    return t("正在连接 Agent", "Connecting to agent");
  },
  get generating() {
    return t("正在归纳任务目标和验收要求", "Summarizing goals and acceptance criteria");
  },
  get validating() {
    return t("正在检查生成内容", "Checking the draft");
  },
  get ready() {
    return t("任务草稿已就绪，请审查", "Draft ready for review");
  },
  get error() {
    return t("任务整理未完成", "Task draft incomplete");
  },
  get cancelled() {
    return t("已停止整理", "Drafting stopped");
  },
} as const;
export const useTaskSummaries = create<{
  jobs: TaskSummaryEntry[];
  selectedId?: string;
}>(() => ({ jobs: [] }));
const dismissed = new Set<string>();
const stopped = new Set<string>();
const notified = new Set<string>();
let tracking: Promise<void> | undefined;
let listening: Promise<unknown> | undefined;

export function applyTaskSummary(job: TaskSummaryJob) {
  if (dismissed.has(job.id) || (stopped.has(job.id) && job.phase !== "cancelled")) return;
  const previous = useTaskSummaries.getState().jobs.find((entry) => entry.id === job.id);
  if (previous && previous.revision >= job.revision) return;
  const session = useHub.getState().sessions.find((session) => session.id === job.sessionId);
  const result = job.result && previous?.phase !== "ready" ? job.result : undefined;
  const entry: TaskSummaryEntry = {
    title: "",
    instruction: "",
    linked: !job.messageId && session?.mode !== "team",
    manual: false,
    ...previous,
    ...job,
    sourceName:
      job.sourceName || previous?.sourceName || session?.name || t("来源会话", "Source chat"),
    agentName: job.agentName || previous?.agentName || t("当前 Agent", "Current agent"),
    ...(result || {}),
  };
  useTaskSummaries.setState((state) => ({
    jobs: [...state.jobs.filter((entry) => entry.id !== job.id), entry],
  }));
  if (job.phase === "ready" && !notified.has(job.id)) {
    notified.add(job.id);
    message(
      t("任务草稿已就绪，请审查后创建。", "Review the draft before creating the task."),
      "success",
      { description: entry.sourceName },
    );
  }
}

export async function refreshTaskSummaries() {
  const jobs = await call<TaskSummaryJob[]>("task_inbox_summary_list");
  jobs.forEach(applyTaskSummary);
}
export function initTaskSummaries() {
  if (!tracking)
    tracking = (async () => {
      if (desktop) {
        if (!listening)
          listening = listen<TaskSummaryJob>("task-summary-update", ({ payload }) =>
            applyTaskSummary(payload),
          ).catch((error) => {
            listening = undefined;
            throw error;
          });
        await listening;
      }
      await refreshTaskSummaries();
    })().catch((error) => {
      tracking = undefined;
      throw error;
    });
  return tracking;
}
export function selectTaskSummary(id?: string) {
  useTaskSummaries.setState({ selectedId: id });
}
export function editTaskSummary(
  id: string,
  patch: Partial<Pick<TaskSummaryEntry, "title" | "instruction" | "linked" | "manual">>,
) {
  useTaskSummaries.setState((state) => ({
    jobs: state.jobs.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
  }));
}
export function startTaskSummary(session: Session, messageId?: string) {
  const existing = useTaskSummaries
    .getState()
    .jobs.find(
      (job) =>
        job.sessionId === session.id && job.messageId === messageId && job.phase !== "cancelled",
    );
  if (existing) {
    selectTaskSummary(existing.id);
    return existing.id;
  }
  const id = uid();
  const now = Date.now();
  const entry: TaskSummaryEntry = {
    id,
    sessionId: session.id,
    messageId,
    phase: "preparing",
    revision: 0,
    startedAt: now,
    updatedAt: now,
    sourceName: session.name,
    agentName:
      useHub.getState().agents.find((agent) => agent.id === session.agentId)?.name ||
      t("当前 Agent", "Current agent"),
    title: "",
    instruction: "",
    linked: !messageId && session.mode !== "team",
    manual: false,
  };
  useTaskSummaries.setState((state) => ({ jobs: [...state.jobs, entry], selectedId: id }));
  void (async () => {
    await initTaskSummaries();
    await syncHostProjection();
    if (dismissed.has(id) || stopped.has(id)) return;
    const job = await call<TaskSummaryJob>("task_inbox_summary_start", {
      sessionId: session.id,
      messageId,
      requestId: id,
    });
    if (dismissed.has(id)) {
      await call("task_inbox_summary_dismiss", { requestId: id });
      return;
    }
    if (stopped.has(id)) {
      await call("task_inbox_cancel_summary", { requestId: id });
      return;
    }
    applyTaskSummary(job);
  })().catch((error) => {
    if (dismissed.has(id)) return;
    const current = useTaskSummaries.getState().jobs.find((job) => job.id === id);
    if (current && current.phase !== "cancelled")
      applyTaskSummary({
        ...current,
        phase: "error",
        revision: current.revision + 1,
        error: errorText(error),
        updatedAt: Date.now(),
      });
  });
  return id;
}
export async function stopTaskSummary(id: string) {
  const current = useTaskSummaries.getState().jobs.find((job) => job.id === id);
  if (!current || !summaryRunning(current)) return;
  stopped.add(id);
  useTaskSummaries.setState((state) => ({
    jobs: state.jobs.map((job) =>
      job.id === id ? { ...job, phase: "cancelled", updatedAt: Date.now() } : job,
    ),
  }));
  await call("task_inbox_cancel_summary", { requestId: id });
  await refreshTaskSummaries();
}
export async function dismissTaskSummary(id: string) {
  dismissed.add(id);
  useTaskSummaries.setState((state) => ({
    jobs: state.jobs.filter((job) => job.id !== id),
    selectedId: state.selectedId === id ? undefined : state.selectedId,
  }));
  await call("task_inbox_summary_dismiss", { requestId: id });
}
