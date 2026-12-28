import { localize } from "./mobile-copy";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import type { MobileSession, NativeRemoteTask, Snapshot } from "./connection-types";
import type { BackgroundWork } from "@lumo/protocol/remote-types";
import { connection } from "./connection";

type BackgroundCatalog = Pick<Snapshot, "agents" | "workspaces" | "providerInstances"> & {
  composerCatalog?: boolean;
  conversations?: boolean;
  attachments?: boolean;
  assistantAgentId?: string;
  roles?: { id: string; name: string }[];
};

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

export function useBackgroundConversation(
  deviceId: string | undefined,
  task: NativeRemoteTask | undefined,
) {
  const [data, setData] = useState<{
    key: string;
    messages: MobileSession["messages"];
    work: BackgroundWork[];
    before?: number | null;
  }>();
  const [earlier, setEarlier] = useState<{
    key: string;
    messages: MobileSession["messages"];
    before: number | null;
  }>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const key = task?.conversation && deviceId ? JSON.stringify([deviceId, task.sessionId]) : "";
  useEffect(() => {
    if (!key || !deviceId || !task) return;
    let active = true,
      pending = false;
    const refresh = async () => {
      if (!active || pending) return;
      pending = true;
      try {
        const history = await connection.requestToDevice<{
          messages: MobileSession["messages"];
          before?: number | null;
        }>(deviceId, "native_session_read", { sessionId: task.sessionId });
        const work =
          task.conversation?.mode === "assistant"
            ? await connection.requestToDevice<{ items: BackgroundWork[] }>(
                deviceId,
                "native_assistant_work",
                { sessionId: task.sessionId },
              )
            : { items: [] };
        if (active)
          setData((previous) => {
            if (previous?.key !== key)
              return { key, messages: history.messages, work: work.items, before: history.before };
            const ids = new Set(history.messages.map((message) => message.id));
            return {
              key,
              messages: [
                ...previous.messages.filter((message) => !ids.has(message.id)),
                ...history.messages,
              ],
              work: work.items,
              before: previous.before,
            };
          });
      } catch {
        // Keep the last complete history during temporary relay loss.
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [key, task?.id, task?.status, deviceId]);
  const latest = data?.key === key ? data : undefined;
  const loaded = earlier?.key === key ? earlier : undefined;
  // Retain messages that have moved outside the latest rolling page.
  const messages = useMemo(() => {
    if (!latest || !loaded) return latest?.messages || [];
    const latestIds = new Set(latest.messages.map((message) => message.id));
    return [...loaded.messages.filter((message) => !latestIds.has(message.id)), ...latest.messages];
  }, [latest, loaded]);
  const before = loaded ? loaded.before : latest?.before;
  const loadEarlier = async () => {
    if (!deviceId || !task || before == null || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const page = await connection.requestToDevice<{
        messages: MobileSession["messages"];
        before: number | null;
      }>(deviceId, "native_session_read", { sessionId: task.sessionId, before });
      setEarlier((previous) => {
        const ids = new Set(page.messages.map((message) => message.id));
        const prior = previous?.key === key ? previous.messages : [];
        return {
          key,
          messages: [...page.messages, ...prior.filter((message) => !ids.has(message.id))],
          before: page.before,
        };
      });
    } finally {
      setLoadingEarlier(false);
    }
  };
  return latest
    ? {
        ...latest,
        messages,
        before,
        loadEarlier,
        loadingEarlier,
      }
    : undefined;
}

export function backgroundSession(
  task: NativeRemoteTask,
  history?: MobileSession["messages"],
): MobileSession {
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
    mode: task.conversation?.mode === "team" ? "team" : "single",
    created: task.createdAt,
    agentId: task.conversation?.agentId || "",
    profileId: task.conversation?.profileId || undefined,
    nativeModel: task.conversation?.nativeModel || undefined,
    providerInstanceId: task.conversation?.providerInstanceId || undefined,
    reasoningEffort: task.conversation?.reasoningEffort || undefined,
    workspaceId: task.project?.id || "",
    messages: history?.length
      ? history
      : [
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
