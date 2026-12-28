import { t } from "./i18n";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { scheduleSettingsKeys, type RemoteSchedule } from "@lumo/protocol/task-center";
import { computerObjectId, computerReference, sourceObjectId } from "./computer-identity";
import { computerName, computerRequest, useComputerWorkspace } from "./computer-workspace";
import { devices } from "./devices";
import { useHub } from "./store";
import type { ScheduledTask } from "./types";
import * as local from "./schedules";
import { errorText } from "./bridge";

type SchedulePage = { items: ScheduledTask[]; error: string; loading: boolean; updated: number };
export const useComputerSchedules = create<{ pages: Record<string, SchedulePage> }>(() => ({
  pages: {},
}));
const rawSchedules = new WeakMap<ScheduledTask, RemoteSchedule>();
const pending = new Map<string, Promise<void>>();
const refreshAgain = new Set<string>();
const fullDetails = new Map<string, ScheduledTask>();
export const computerScheduleSource = (task: ScheduledTask) => rawSchedules.get(task);
function mapSchedule(deviceId: string, remote: RemoteSchedule): ScheduledTask {
  const task: ScheduledTask = {
    ...remote,
    id: computerObjectId(deviceId, remote.id),
    workspaceId: remote.workspaceId ? computerObjectId(deviceId, remote.workspaceId) : "",
    agentId: remote.agentId ? computerObjectId(deviceId, remote.agentId) : "",
    profileId: remote.profileId ? computerObjectId(deviceId, remote.profileId) : "",
    runs: remote.runs.map((run) => ({
      ...run,
      id: computerObjectId(deviceId, run.id),
      sessionId: computerObjectId(deviceId, run.sessionId),
      notification: run.notification || undefined,
      status: ["idle", "thinking", "approval", "completed", "error", "cancelled"].includes(
        run.status,
      )
        ? (run.status as ScheduledTask["runs"][number]["status"])
        : "idle",
      dispatchState:
        run.dispatchState === "not-started" || run.dispatchState === "unknown"
          ? run.dispatchState
          : undefined,
    })),
  };
  rawSchedules.set(task, remote);
  return task;
}
function publishSchedule(deviceId: string, task: ScheduledTask) {
  if (!useComputerWorkspace.getState().computers.some((computer) => computer.id === deviceId))
    return;
  useComputerSchedules.setState((state) => {
    const page = state.pages[deviceId] || { items: [], error: "", loading: false, updated: 0 };
    return {
      pages: {
        ...state.pages,
        [deviceId]: {
          ...page,
          items: [...page.items.filter((item) => item.id !== task.id), task],
          updated: Date.now(),
        },
      },
    };
  });
}
export function refreshComputerSchedules(deviceId: string) {
  const current = pending.get(deviceId);
  if (current) {
    refreshAgain.add(deviceId);
    return current;
  }
  const previous = useComputerSchedules.getState().pages[deviceId];
  const publish = (value: SchedulePage) => {
    if (useComputerWorkspace.getState().computers.some((computer) => computer.id === deviceId))
      useComputerSchedules.setState((state) => ({ pages: { ...state.pages, [deviceId]: value } }));
  };
  publish({
    items: previous?.items || [],
    error: "",
    loading: true,
    updated: previous?.updated || 0,
  });
  const request = (async () => {
    const readPage = async () => {
      const items = new Map<string, ScheduledTask>();
      let offset = 0;
      for (;;) {
        const page = await computerRequest<{ items: RemoteSchedule[]; total: number }>(
          deviceId,
          "schedule_list",
          { offset, preview: true },
        );
        for (const remote of page.items) {
          const id = computerObjectId(deviceId, remote.id);
          const full = fullDetails.get(id);
          const cached = full && rawSchedules.get(full);
          if (cached && remote.viewRevision && cached.viewRevision === remote.viewRevision) {
            // The Server derives the latest run status from its execution queue.
            // A run can finish without changing the stored schedule or history order.
            const updated = new Map(remote.runs.map((run) => [run.id, run]));
            const merged = mapSchedule(deviceId, {
              ...cached,
              busy: remote.busy,
              runs: cached.runs.map((run) => updated.get(run.id) || run),
            });
            items.set(id, merged);
            fullDetails.set(id, merged);
          } else {
            items.set(id, mapSchedule(deviceId, remote));
          }
        }
        offset += page.items.length;
        if (offset >= page.total) break;
        if (!page.items.length)
          throw Error(
            t("定时任务列表尚未取回完整。", "The list of scheduled tasks is incomplete."),
          );
      }
      return [...items.values()];
    };
    try {
      let items: ScheduledTask[];
      do {
        refreshAgain.delete(deviceId);
        items = await readPage();
      } while (refreshAgain.has(deviceId));
      publish({ items, error: "", loading: false, updated: Date.now() });
    } catch (error) {
      publish({
        items: previous?.items || [],
        error: errorText(error),
        loading: false,
        updated: previous?.updated || 0,
      });
    }
  })().finally(() => {
    pending.delete(deviceId);
    refreshAgain.delete(deviceId);
  });
  pending.set(deviceId, request);
  return request;
}
export async function readComputerSchedule(id: string) {
  const reference = computerReference(id);
  if (!reference) return useHub.getState().schedules?.find((task) => task.id === id);
  const remote = await computerRequest<RemoteSchedule>(reference.deviceId, "schedule_get", {
    id: reference.id,
  });
  while (remote.runs.length < (remote.runsTotal || remote.runs.length)) {
    const page = await computerRequest<{
      items: RemoteSchedule["runs"];
      total: number;
      viewRevision?: string;
    }>(reference.deviceId, "schedule_runs", { id: reference.id, offset: remote.runs.length });
    if (page.viewRevision !== remote.viewRevision || !page.items.length)
      throw Error(t("执行记录已变化，请重新读取。", "The run changed. Reload it."));
    remote.runs.push(...page.items);
  }
  const task = mapSchedule(reference.deviceId, remote);
  if (fullDetails.size > 100) fullDetails.delete(fullDetails.keys().next().value!);
  fullDetails.set(id, task);
  publishSchedule(reference.deviceId, task);
  return task;
}

async function action(
  id: string,
  kind: string,
  extra: Record<string, unknown> = {},
  original?: ScheduledTask,
) {
  const reference = computerReference(id);
  if (!reference) throw Error(t("远程计划标识无效。", "The remote schedule ID is invalid."));
  const task =
    original ||
    useComputerSchedules.getState().pages[reference.deviceId]?.items.find((task) => task.id === id);
  const saved = task && rawSchedules.get(task);
  const source = saved?.revision
    ? saved
    : await computerRequest<RemoteSchedule>(reference.deviceId, "schedule_get", {
        id: reference.id,
      });
  if (!source?.revision)
    throw Error(t("计划已变化，请重新打开。", "The schedule changed. Reopen it."));
  const result = await computerRequest<
    (RemoteSchedule & { clearedRuns?: number }) | { deleted: boolean }
  >(reference.deviceId, "schedule_action", {
    id: reference.id,
    revision: source.revision,
    action: kind,
    ...extra,
  });
  if ("deleted" in result) {
    fullDetails.delete(id);
    const page = useComputerSchedules.getState().pages[reference.deviceId];
    if (page)
      useComputerSchedules.setState((state) => ({
        pages: {
          ...state.pages,
          [reference.deviceId]: { ...page, items: page.items.filter((task) => task.id !== id) },
        },
      }));
  } else publishSchedule(reference.deviceId, mapSchedule(reference.deviceId, result));
  return result;
}
export async function saveComputerScheduledTask(task: ScheduledTask, original?: ScheduledTask) {
  const reference = computerReference(task.id);
  if (!reference) return local.saveScheduledTask(task, original);
  const draft = Object.fromEntries(scheduleSettingsKeys.map((key) => [key, task[key]]));
  for (const key of ["workspaceId", "agentId", "profileId"] as const)
    draft[key] = sourceObjectId(String(draft[key] || ""), reference.deviceId);
  if (original) return action(task.id, "save", { draft }, original);
  const created = await computerRequest<RemoteSchedule>(reference.deviceId, "schedule_action", {
    id: reference.id,
    action: "create",
    draft,
  });
  publishSchedule(reference.deviceId, mapSchedule(reference.deviceId, created));
}
export const runComputerScheduledTask = async (id: string, original?: ScheduledTask) =>
  computerReference(id) ? action(id, "run", {}, original) : local.startScheduledTask(id);
export const setComputerScheduledTaskEnabled = async (
  id: string,
  enabled: boolean,
  original?: ScheduledTask,
) =>
  computerReference(id)
    ? action(id, "toggle", { enabled }, original)
    : local.setScheduledTaskEnabled(id, enabled);
export const deleteComputerScheduledTask = async (id: string, original?: ScheduledTask) =>
  computerReference(id) ? action(id, "delete", {}, original) : local.deleteScheduledTask(id);
export async function clearComputerScheduledRuns(
  task: ScheduledTask,
  scope: { runIds: readonly string[] },
) {
  const reference = computerReference(task.id);
  if (!reference)
    return { removed: await local.clearScheduledRuns(task.id, scope), historyComplete: true };
  const runIds = scope.runIds.map((id) => sourceObjectId(id, reference.deviceId));
  let removed = 0;
  let moreRuns = false;
  // Long histories can exceed the relay packet limit. A batch of UUIDs fits in one request.
  const batchSize = 500;
  for (let offset = 0; offset < runIds.length; offset += batchSize) {
    const args = { runIds: runIds.slice(offset, offset + batchSize) };
    const result = await action(
      task.id,
      "clear-selected",
      args,
      offset === 0 ? task : undefined,
    ).catch(async (error) => {
      // Older execution hosts still check the plan revision for a list of run IDs.
      if (errorText(error) !== "计划已更新，请重新打开后操作") throw error;
      const current = await computerRequest<RemoteSchedule>(reference.deviceId, "schedule_get", {
        id: reference.id,
      });
      return action(task.id, "clear-selected", args, mapSchedule(reference.deviceId, current));
    });
    if ("deleted" in result || typeof result.clearedRuns !== "number")
      throw Error(
        t(
          "执行电脑未确认清理结果，请重新打开详情。",
          "The host did not confirm the cleanup. Reopen the details.",
        ),
      );
    removed += result.clearedRuns;
    moreRuns = (result.runsTotal || 0) > result.runs.length;
  }
  if (moreRuns) {
    try {
      await readComputerSchedule(task.id);
    } catch {
      return { removed, historyComplete: false };
    }
  }
  return { removed, historyComplete: true };
}
export const resolveComputerScheduledRun = async (
  id: string,
  runId: string,
  original?: ScheduledTask,
) => {
  const reference = computerReference(id);
  return reference
    ? action(id, "resolve", { runId: sourceObjectId(runId, reference.deviceId) }, original)
    : local.resolveUnacceptedScheduledRun(id, runId);
};
export function isComputerScheduledTaskBusy(id: string) {
  const reference = computerReference(id);
  if (!reference) return local.isScheduledTaskBusy(id);
  if (devices.snapshotFor(reference.deviceId)?.status !== "connected") return true;
  const task = useComputerSchedules
    .getState()
    .pages[reference.deviceId]?.items.find((task) => task.id === id);
  return !task || !!rawSchedules.get(task)?.busy;
}
export async function refreshAllComputerScheduledRuns() {
  const scope = useComputerWorkspace.getState().scopes.schedules;
  if (scope === "local" || scope === "all") await local.refreshScheduledRuns();
  await Promise.allSettled(
    useComputerWorkspace
      .getState()
      .computers.filter(
        (computer) => computer.status === "connected" && (scope === "all" || computer.id === scope),
      )
      .map(async (computer) => {
        await computerRequest(computer.id, "schedule_refresh");
        await refreshComputerSchedules(computer.id);
      }),
  );
}

export function useComputerSchedulePage() {
  const scope = useComputerWorkspace((state) => state.scopes.schedules);
  const computers = useComputerWorkspace((state) => state.computers);
  const pages = useComputerSchedules((state) => state.pages);
  const localTasks = useHub((state) => state.schedules);
  useEffect(() => {
    if (scope === "local") return;
    const versions = new Map<string, string | undefined>();
    const refresh = () => {
      for (const computer of computers)
        if (scope === "all" || computer.id === scope) {
          const connection = devices.snapshotFor(computer.id);
          if (connection?.status !== "connected") continue;
          const version = connection.snapshot.taskCenterVersion;
          if (!versions.has(computer.id) || versions.get(computer.id) !== version) {
            versions.set(computer.id, version);
            void refreshComputerSchedules(computer.id);
          }
        }
    };
    refresh();
    return devices.subscribe(refresh);
  }, [scope, computers]);
  const tasks = useMemo(() => {
    if (scope === "local" || !computers.length) return localTasks || [];
    const tasks = scope === "all" ? [...(localTasks || [])] : [];
    for (const computer of computers)
      if (scope === "all" || computer.id === scope)
        tasks.push(...(pages[computer.id]?.items || []));
    return tasks;
  }, [scope, computers, pages, localTasks]);
  return { scope, tasks, pages, sourceName: computerName };
}

useComputerWorkspace.subscribe((state) => {
  const ids = new Set(state.computers.map((computer) => computer.id));
  const pages = useComputerSchedules.getState().pages;
  if (Object.keys(pages).some((id) => !ids.has(id)))
    useComputerSchedules.setState({
      pages: Object.fromEntries(Object.entries(pages).filter(([id]) => ids.has(id))),
    });

  for (const id of fullDetails.keys()) {
    const owner = computerReference(id)?.deviceId;
    if (owner && !ids.has(owner)) fullDetails.delete(id);
  }
});
