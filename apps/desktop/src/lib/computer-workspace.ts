import { t } from "./i18n";
import { create } from "zustand";
import { useCallback, useSyncExternalStore } from "react";
import {
  sessionResultReadCapability,
  type MobileSession,
  type RemoteModelOptions,
  type RemoteSessionIndex,
  type RemoteSessionSummary,
  type SavedDevice,
  type Snapshot,
} from "@lumo/protocol/remote-types";
import { createModelCatalogCache } from "@lumo/protocol/remote-model-catalog";
import { call, errorText } from "./bridge";
import { devices } from "./devices";
import { deviceRead, deviceRemove, deviceWrite } from "./device-storage";
import { useHub } from "./store";
import {
  computerObjectId,
  computerReference,
  managedComputers,
  validComputerScope,
  type ComputerScope,
} from "./computer-identity";
import type { NavigationSession } from "./navigation-sessions";
import { sessionActivity } from "./sessions";
import type { Workspace } from "./types";

export type ComputerSection = "sessions" | "tasks" | "schedules" | "teams";
export type ComputerSessionTarget = { deviceId: string; sessionId: string; workspaceId?: string };
export type ComputerIndex = {
  items: RemoteSessionSummary[];
  version: string;
  updated: number;
  complete: boolean;
  loading: boolean;
  error: string;
};
const scopeKey = "lumo.computer-scopes.v1";
const emptyScopes = { sessions: "local", tasks: "local", schedules: "local", teams: "local" };
function savedScopes(): Record<ComputerSection, ComputerScope> {
  try {
    const saved = JSON.parse(localStorage.getItem(scopeKey) || "{}");
    return Object.fromEntries(
      Object.entries(emptyScopes).map(([section, fallback]) => [
        section,
        section !== "teams" && typeof saved[section] === "string" ? saved[section] : fallback,
      ]),
    ) as Record<ComputerSection, ComputerScope>;
  } catch {
    return { ...emptyScopes };
  }
}
export const useComputerWorkspace = create<{
  computers: SavedDevice[];
  localComputerId: string;
  localName: string;
  scopes: Record<ComputerSection, ComputerScope>;
  indexes: Record<string, ComputerIndex>;
  active?: ComputerSessionTarget;
}>(() => ({
  computers: [],
  localComputerId: "",
  localName: "",
  scopes: savedScopes(),
  indexes: {},
}));

// Revocation followed by reauthorization must not adopt a previous membership's response.
const membershipEpochs = new Map<string, number>();
export const computerModelCatalogs = createModelCatalogCache(
  ({ deviceId, ...args }, refresh) =>
    computerRequest<RemoteModelOptions>(deviceId, "agent_models", { ...args, refresh }),
  {
    getItem: async (key) => localStorage.getItem(key),
    setItem: async (key, value) => localStorage.setItem(key, value),
  },
);
useComputerWorkspace.subscribe((state, previous) => {
  for (const old of previous.computers) {
    const current = state.computers.find((computer) => computer.id === old.id);
    if (!current || current.authorized === false || current.computerId !== old.computerId) {
      membershipEpochs.set(old.id, (membershipEpochs.get(old.id) || 0) + 1);
      computerModelCatalogs.invalidateDevice(old.id);
    }
  }
});

export function setComputerScope(
  section: ComputerSection,
  scope: ComputerScope,
  { keepSession = false }: { keepSession?: boolean } = {},
) {
  const state = useComputerWorkspace.getState();
  const scopes = {
    ...state.scopes,
    [section]: validComputerScope(
      section === "teams" && scope === "all" ? "local" : scope,
      state.computers,
    ),
  };
  if (scopes[section] === state.scopes[section]) return;
  useComputerWorkspace.setState({
    scopes,
    ...(section === "sessions" && !keepSession
      ? {
          active: ["local", "all"].includes(scopes.sessions)
            ? undefined
            : { deviceId: scopes.sessions, sessionId: "" },
        }
      : {}),
  });
  if (section === "sessions" && !keepSession)
    useHub.getState().update({ activeSession: "", activeWorkspace: "" });
  try {
    localStorage.setItem(scopeKey, JSON.stringify(scopes));
  } catch {
    // Optional view preferences must not block navigation.
  }
}

export function computerName(deviceId: string) {
  return (
    useComputerWorkspace.getState().computers.find((computer) => computer.id === deviceId)?.name ||
    t("原电脑", "Source computer")
  );
}

export function useComputerConnection(deviceId: string) {
  return useSyncExternalStore(
    devices.subscribe,
    useCallback(() => devices.snapshotFor(deviceId), [deviceId]),
  );
}

export function computerRequest<T>(
  deviceId: string,
  method: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  // Bind the route before awaiting. Browsing scope never participates in command routing.
  const computer = useComputerWorkspace.getState().computers.find((item) => item.id === deviceId);
  if (
    !computer ||
    computer.authorized === false ||
    devices.snapshotFor(deviceId)?.authorization === "revoked"
  )
    return Promise.reject(
      Error(
        t(
          "电脑连接已移除或授权已失效。",
          "The computer was disconnected or its authorization expired.",
        ),
      ),
    );
  if (devices.snapshotFor(deviceId)?.status !== "connected")
    return Promise.reject(
      Error(
        t(
          "{0} 暂时无法连接，草稿和已有记录仍然保留。",
          "{0} is temporarily unavailable. Drafts and existing records are still available.",
          computer.name,
        ),
      ),
    );
  const epoch = membershipEpochs.get(deviceId) || 0;
  const identity = computer.computerId;
  return devices.requestToDevice<T>(deviceId, method, args).then((result) => {
    const current = useComputerWorkspace.getState().computers.find((item) => item.id === deviceId);
    if (
      !current ||
      current.authorized === false ||
      current.computerId !== identity ||
      (membershipEpochs.get(deviceId) || 0) !== epoch ||
      devices.snapshotFor(deviceId)?.authorization === "revoked"
    )
      throw Error(
        t(
          "电脑连接已移除或授权已失效，本次返回未应用。",
          "The computer was disconnected or its authorization expired. Its response was discarded.",
        ),
      );
    return result;
  });
}

export function openComputerSession(deviceId: string, sessionId: string, workspaceId?: string) {
  useComputerWorkspace.setState({ active: { deviceId, sessionId, workspaceId } });
  useHub.getState().update({ page: "workbench" });
}

export function unreadComputerSessionResultId(session?: MobileSession) {
  if (
    session?.messageView === "full" &&
    session.historyVersion === session.detailVersion &&
    (!session.messageTotal || session.messages.length) &&
    !session.result?.viewed
  )
    return session.result?.id;
}

export function markComputerSessionViewed(deviceId: string, sessionId: string, resultId?: string) {
  const snapshot = devices.snapshotFor(deviceId)?.snapshot;
  if (!resultId || !snapshot?.capabilities?.includes(sessionResultReadCapability)) return;
  const current = snapshot.sessions.find((session) => session.id === sessionId);
  if (unreadComputerSessionResultId(current) !== resultId) return;
  void computerRequest(deviceId, "mark_session_viewed", { sessionId, resultId }).catch(() => {});
}

export function leaveComputerSession() {
  useComputerWorkspace.setState({ active: undefined });
}

export function newComputerSession(workspaceId?: string) {
  const reference = computerReference(workspaceId);
  const scope = useComputerWorkspace.getState().scopes.sessions;
  if (reference) openComputerSession(reference.deviceId, "", reference.id);
  else if (scope !== "local" && scope !== "all") openComputerSession(scope, "");
  else {
    leaveComputerSession();
    if (workspaceId) useHub.getState().newSession("single", workspaceId);
    else useHub.getState().newSession();
  }
}

export async function manageComputerSession(
  targetId: string,
  action: "pin" | "archive" | "restore" | "delete",
  name?: string,
) {
  const reference = computerReference(targetId);
  if (!reference) throw Error(t("远程会话标识无效。", "The remote chat ID is invalid."));
  const snapshot = await computerRequest<Snapshot>(reference.deviceId, "manage_session", {
    sessionId: reference.id,
    ...(name !== undefined ? { name } : { action }),
  });
  // The response belongs to this source even when the user has since changed pages.
  devices.updateSnapshotFor(reference.deviceId, snapshot);
  await refreshComputerIndex(reference.deviceId, true);
  const active = useComputerWorkspace.getState().active;
  if (
    (action === "archive" || action === "delete") &&
    active?.deviceId === reference.deviceId &&
    active.sessionId === reference.id
  )
    leaveComputerSession();
}

const indexRequests = new Map<string, Promise<void>>();
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
const cacheLoaded = new Set<string>();
const emptyIndex = (): ComputerIndex => ({
  items: [],
  version: "",
  updated: 0,
  complete: false,
  loading: false,
  error: "",
});
function updateIndex(deviceId: string, update: Partial<ComputerIndex>) {
  if (!useComputerWorkspace.getState().computers.some((computer) => computer.id === deviceId))
    return;
  useComputerWorkspace.setState((state) => ({
    indexes: {
      ...state.indexes,
      [deviceId]: { ...(state.indexes[deviceId] || emptyIndex()), ...update },
    },
  }));
}
async function restoreIndex(deviceId: string) {
  if (cacheLoaded.has(deviceId)) return;
  cacheLoaded.add(deviceId);
  try {
    const raw = await deviceRead(`workspace-index.${deviceId}`);
    if (!raw) return;
    const saved = JSON.parse(raw) as ComputerIndex;
    if (
      Array.isArray(saved.items) &&
      saved.items.length <= 500 &&
      saved.items.every((item) => typeof item.id === "string" && typeof item.name === "string") &&
      typeof saved.updated === "number" &&
      Date.now() - saved.updated < 86_400_000 &&
      !useComputerWorkspace.getState().indexes[deviceId]?.updated
    )
      updateIndex(deviceId, { ...saved, loading: false, error: "" });
  } catch {
    // A missing or expired cache does not erase the live source.
  }
}

function supportsComputerIndex(snapshot: Snapshot) {
  return snapshot.capabilities?.some(
    (capability) =>
      capability === "desktop_workspace_v1" || capability === "workbench_conversations_v1",
  );
}

export function refreshComputerIndex(deviceId: string, force = false): Promise<void> {
  const pending = indexRequests.get(deviceId);
  if (pending) return pending;
  const connection = devices.snapshotFor(deviceId);
  if (connection?.status !== "connected") return Promise.resolve();
  const previous = useComputerWorkspace.getState().indexes[deviceId];
  if (
    !force &&
    previous?.complete &&
    previous.version &&
    previous.version === connection.snapshot.sessionIndexVersion
  )
    return Promise.resolve();
  const request = (async () => {
    updateIndex(deviceId, { loading: true, error: "" });
    try {
      if (!supportsComputerIndex(connection.snapshot)) {
        const items = connection.snapshot.sessions.map(({ messages, ...session }) => ({
          ...session,
          ...sessionActivity(session, messages, !!session.busy),
        }));
        updateIndex(deviceId, {
          items,
          version: connection.snapshot.sessionIndexVersion || "legacy",
          complete: false,
          loading: false,
          updated: Date.now(),
          error: t(
            "此电脑尚未支持完整会话索引，当前仅显示已同步记录；更新 Lumo 后可查看全部会话。",
            "Only synced chats appear here. Update Lumo on this computer to view all chats.",
          ),
        });
        return;
      }
      // Every page in a complete index must describe the same source revision.
      let index: ComputerIndex | undefined;
      for (let attempt = 0; attempt < 3 && !index; attempt++) {
        const items = new Map<string, RemoteSessionSummary>();
        let offset = 0,
          version = "",
          changed = false;
        for (;;) {
          const page = await computerRequest<RemoteSessionIndex>(deviceId, "session_index", {
            offset,
            limit: 100,
          });
          if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0)
            throw Error(
              t("电脑返回的会话索引无效。", "This computer returned an invalid chat index."),
            );
          if (version && version !== page.version) {
            changed = true;
            break;
          }
          version = page.version;
          page.items.forEach((item) => items.set(item.id, item));
          offset += page.items.length;
          if (offset >= page.total) break;
          if (!page.items.length)
            throw Error(
              t("会话索引尚未取回完整，请重试。", "The chat index is incomplete. Try again."),
            );
        }
        if (!changed)
          index = {
            items: [...items.values()],
            version,
            complete: true,
            loading: false,
            updated: Date.now(),
            error: "",
          };
      }
      if (!index)
        throw Error(
          t(
            "会话列表正在变化，已保留原记录，请稍后刷新。",
            "The chat list is changing. Existing entries are still available. Refresh in a moment.",
          ),
        );
      updateIndex(deviceId, index);
      // Cache metadata only. Full transcripts are subscribed to on demand.
      const cached = {
        ...index,
        items: index.items.slice(0, 500),
        complete: index.items.length <= 500,
      };
      if (
        JSON.stringify(cached).length < 200000 &&
        useComputerWorkspace.getState().computers.some((computer) => computer.id === deviceId)
      ) {
        try {
          await deviceWrite(`workspace-index.${deviceId}`, JSON.stringify(cached));
          if (
            !useComputerWorkspace.getState().computers.some((computer) => computer.id === deviceId)
          )
            await deviceRemove(`workspace-index.${deviceId}`);
        } catch {
          /* Metadata caching must not block live navigation. */
        }
      }
    } catch (error) {
      updateIndex(deviceId, { loading: false, error: errorText(error) });
    }
  })().finally(() => indexRequests.delete(deviceId));
  indexRequests.set(deviceId, request);
  return request;
}

let initialized = false;
export async function initComputerWorkspace() {
  if (initialized) return;
  initialized = true;
  try {
    const info = await call<{ id: string; name: string }>("desktop_device_info");
    useComputerWorkspace.setState({ localComputerId: info.id, localName: info.name });
  } catch {
    // Older fixtures can still exercise local navigation without device metadata.
  }
  const synchronize = () => {
    const state = useComputerWorkspace.getState();
    const computers = managedComputers(devices.state.devices || [], state.localComputerId);
    const computersChanged = JSON.stringify(computers) !== JSON.stringify(state.computers);
    // A saved scope can be invalid at startup even when both computer lists are empty.
    const hasInvalidScope = Object.values(state.scopes).some(
      (scope) => scope !== validComputerScope(scope, computers),
    );
    if (computersChanged || hasInvalidScope) {
      const ids = new Set(computers.map((computer) => computer.id));
      const scopes = Object.fromEntries(
        Object.entries(state.scopes).map(([section, scope]) => [
          section,
          validComputerScope(scope, computers),
        ]),
      ) as typeof state.scopes;
      useComputerWorkspace.setState({
        computers,
        scopes,
        indexes: Object.fromEntries(Object.entries(state.indexes).filter(([id]) => ids.has(id))),
      });
      for (const old of state.computers)
        if (!ids.has(old.id)) {
          clearTimeout(refreshTimers.get(old.id));
          refreshTimers.delete(old.id);
          cacheLoaded.delete(old.id);
          void deviceRemove(`workspace-index.${old.id}`).catch(() => {});
        }
    }
    for (const computer of computers) {
      void restoreIndex(computer.id);
      const connection = devices.snapshotFor(computer.id);
      const index = useComputerWorkspace.getState().indexes[computer.id];
      if (
        connection?.status === "connected" &&
        !refreshTimers.has(computer.id) &&
        (!index?.updated ||
          (supportsComputerIndex(connection.snapshot) &&
            (!index.complete || index.version !== connection.snapshot.sessionIndexVersion)))
      ) {
        refreshTimers.set(
          computer.id,
          setTimeout(() => {
            refreshTimers.delete(computer.id);
            void refreshComputerIndex(computer.id);
          }, 400),
        );
      }
    }
  };
  devices.subscribe(synchronize);
  synchronize();
}

export function computerNavigation(
  scope: ComputerScope,
  localSessions: NavigationSession[],
  localWorkspaces: Workspace[],
  state = useComputerWorkspace.getState(),
) {
  if (scope === "local" || !state.computers.length)
    return { sessions: localSessions, workspaces: localWorkspaces };
  const selected = state.computers.filter((computer) => scope === "all" || computer.id === scope);
  const workspaces: Workspace[] = scope === "all" ? [...localWorkspaces] : [];
  const sessions: NavigationSession[] = scope === "all" ? [...localSessions] : [];
  for (const computer of selected) {
    const snapshot = devices.snapshotFor(computer.id)?.snapshot;
    for (const workspace of snapshot?.workspaces || [])
      workspaces.push({
        ...workspace,
        path: "",
        id: computerObjectId(computer.id, workspace.id),
        name: scope === "all" ? `${workspace.name} · ${computer.name}` : workspace.name,
      });
    for (const workspaceId of new Set(
      (state.indexes[computer.id]?.items || [])
        .map((session) => session.workspaceId)
        .filter(Boolean),
    )) {
      const id = computerObjectId(computer.id, workspaceId!);
      if (!workspaces.some((workspace) => workspace.id === id))
        workspaces.push({
          id,
          name: t("原项目 · {0}", "Original project · {0}", computer.name),
          path: "",
        });
    }
    for (const session of state.indexes[computer.id]?.items || [])
      sessions.push({
        ...session,
        id: computerObjectId(computer.id, session.id),
        workspaceId: session.workspaceId ? computerObjectId(computer.id, session.workspaceId) : "",
        busy: computer.status === "connected" && !!session.busy,
        approval: session.status === "approval",
        started: session.status !== "idle",
        completedAt:
          session.status === "completed" && !session.busy
            ? (session.completedAt ?? session.activity)
            : undefined,
        computerName: scope === "all" && !session.workspaceId ? computer.name : undefined,
      });
  }
  return { sessions, workspaces };
}

export function selectedComputerSession(target: ComputerSessionTarget): MobileSession | undefined {
  return devices
    .snapshotFor(target.deviceId)
    ?.snapshot.sessions.find((session) => session.id === target.sessionId);
}
