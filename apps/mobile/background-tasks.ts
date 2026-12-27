import { localize } from "./mobile-copy";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import type { MobileSession, NativeRemoteTask, Snapshot } from "./connection-types";
import { connection } from "./connection";

type BackgroundCatalog = Pick<Snapshot, "agents" | "workspaces"> & { composerCatalog?: boolean };

export function useBackgroundCatalog(deviceId: string | undefined, enabled: boolean) {
  const [catalog, setCatalog] = useState<BackgroundCatalog>();
  const [error, setError] = useState("");
  useEffect(() => {
    setCatalog(undefined);
    setError("");
    if (!deviceId || !enabled) return;
    let active = true;
    void connection.requestToDevice<BackgroundCatalog>(deviceId, "native_catalog").then(
      (value) => {
        if (active) setCatalog(value);
      },
      (reason) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [deviceId, enabled]);
  return { catalog, error };
}

export function useBackgroundTasks(deviceId: string | undefined, enabled: boolean) {
  const [cache, setCache] = useState<{ deviceId: string; tasks: NativeRemoteTask[] }>();
  const refresh = useCallback(async () => {
    if (!deviceId || !enabled || AppState.currentState === "background") return;
    const { tasks } = await connection.requestToDevice<{ tasks: NativeRemoteTask[] }>(
      deviceId,
      "native_tasks",
    );
    if (connection.state.activeDeviceId === deviceId) setCache({ deviceId, tasks });
  }, [deviceId, enabled]);
  useEffect(() => {
    if (!enabled) return;
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        await refresh();
      } catch {
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = setInterval(poll, 3000);
    return () => clearInterval(timer);
  }, [enabled, refresh]);
  const add = (task: NativeRemoteTask) => {
    if (!deviceId || connection.state.activeDeviceId !== deviceId) return;
    setCache((previous) => ({
      deviceId,
      tasks: [
        task,
        ...(previous?.deviceId === deviceId
          ? previous.tasks.filter((item) => item.id !== task.id)
          : []),
      ],
    }));
  };
  return { tasks: cache && cache.deviceId === deviceId ? cache.tasks : [], refresh, add };
}

export function backgroundSession(task: NativeRemoteTask): MobileSession {
  const result = task.result?.status || task.status;
  const status =
    task.status === "approval"
      ? "approval"
      : ["running", "queued"].includes(task.status)
        ? "thinking"
        : ["completed", "succeeded"].includes(result)
          ? "completed"
          : ["failed", "error"].includes(result)
            ? "error"
            : result;
  return {
    id: task.sessionId,
    name: task.text.trim().slice(0, 60) || localize("后台任务", "Background task"),
    status,
    mode: "single",
    created: task.createdAt,
    agentId: "",
    workspaceId: task.project?.id || "",
    messages: [
      {
        id: task.id,
        runId: task.runId,
        role: "user",
        name: localize("你", "You"),
        text: task.text,
        time: task.createdAt,
      },
    ],
  };
}
