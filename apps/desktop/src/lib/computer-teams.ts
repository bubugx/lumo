import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import {
  emptyCollaboration,
  type CollaborationCommand,
  type CollaborationState,
} from "@lumo/protocol/team-collaboration";
import {
  requestTeamWorkspace,
  sendRemoteTeamChat,
  teamWorkspaceCapability,
  withRemoteTeamUploads,
  type TeamChatDraft,
} from "@lumo/protocol/team-chat";
import { call, errorText, uid } from "./bridge";
import { computerReference } from "./computer-identity";
import { computerRequest, useComputerConnection, useComputerWorkspace } from "./computer-workspace";
import { devices } from "./devices";
import { t } from "./i18n";
import {
  changesTeamMembership,
  useTeamCollaboration,
  type TeamCommandReceipt,
} from "./team-collaboration";

export const TeamComputer = createContext<string | undefined>(undefined);
export const useTeamComputer = () => useContext(TeamComputer);
export const teamComputer = (scope: string) =>
  scope === "local" || scope === "all" ? undefined : scope;

type RemoteTeam = {
  snapshot: CollaborationState;
  loaded: boolean;
  version?: string;
  error: string;
};
const empty: RemoteTeam = { snapshot: emptyCollaboration(), loaded: false, error: "" };
const useRemoteTeams = create<{ byDevice: Record<string, RemoteTeam> }>(() => ({ byDevice: {} }));
const requests = new Map<string, object>();

export function teamCall<T>(
  deviceId: string | undefined,
  operation: string,
  args: Record<string, unknown> = {},
) {
  if (!deviceId) return call<T>(operation, args);
  return requestTeamWorkspace<T>(
    (method, params) => computerRequest(deviceId, method, params),
    operation,
    args,
  );
}

export async function sendComputerTeamCommand(
  deviceId: string,
  command: CollaborationCommand,
  localId?: string,
) {
  if (
    (command.action === "comment" || command.action === "reply-comment") &&
    command.images?.length
  ) {
    const { images, ...request } = command;
    return withRemoteTeamUploads(
      (method, args) => computerRequest(deviceId, method, args),
      images,
      uid,
      (uploads) =>
        teamCall<TeamCommandReceipt>(deviceId, "team_collaboration_command", {
          request,
          localId,
          uploads,
        }),
    );
  }
  const receipt = await teamCall<TeamCommandReceipt>(deviceId, "team_collaboration_command", {
    request: command,
    localId,
  });
  if (changesTeamMembership(command.action)) {
    requests.delete(deviceId);
    publish(deviceId, { snapshot: receipt.state, loaded: true, error: "" });
  }
  return receipt;
}

export async function sendTeamChat(
  deviceId: string | undefined,
  teamId: string,
  draft: TeamChatDraft,
) {
  if (!deviceId) return teamCall(deviceId, "team_chat_send", { teamId, draft });
  return sendRemoteTeamChat(
    (method, args) => computerRequest(deviceId, method, args),
    teamId,
    draft,
    uid,
  );
}

function publish(deviceId: string, state: RemoteTeam) {
  useRemoteTeams.setState(({ byDevice }) => ({ byDevice: { ...byDevice, [deviceId]: state } }));
}

export function computerTeamSnapshot(deviceId?: string) {
  return deviceId
    ? (useRemoteTeams.getState().byDevice[deviceId] ?? empty).snapshot
    : useTeamCollaboration.getState().snapshot;
}

export async function refreshComputerTeam(deviceId: string, refreshNow = false) {
  const request = {};
  requests.set(deviceId, request);
  const previous = useRemoteTeams.getState().byDevice[deviceId] ?? empty;
  try {
    const { snapshot, version } = await teamCall<{
      snapshot?: CollaborationState;
      version: string;
    }>(deviceId, "team_collaboration_state", { refreshNow, version: previous.version });
    const next = snapshot ?? previous.snapshot;
    if (requests.get(deviceId) === request)
      publish(deviceId, { snapshot: next, loaded: true, version, error: "" });
    return next;
  } catch (reason) {
    if (requests.get(deviceId) === request)
      publish(deviceId, { ...previous, error: errorText(reason) });
    throw reason;
  } finally {
    if (requests.get(deviceId) === request) requests.delete(deviceId);
  }
}

export function useComputerTeam(deviceId?: string, watch = true) {
  const local = useTeamCollaboration((state) => state.snapshot);
  const localLoaded = useTeamCollaboration((state) => state.loaded);
  const remote = useRemoteTeams((state) => (deviceId && state.byDevice[deviceId]) || empty);
  const connection = useComputerConnection(deviceId ?? "");
  const supported = connection?.snapshot.capabilities?.includes(teamWorkspaceCapability);
  const enabled = connection?.snapshot.teamCollaborationEnabled;
  const connected = connection?.status === "connected";
  const epoch = connection?.connectionEpoch;
  useEffect(() => {
    if (!deviceId || !watch || !connected || !supported) return;
    const refresh = () => {
      if (!requests.has(deviceId)) void refreshComputerTeam(deviceId).catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => window.clearInterval(timer);
  }, [deviceId, watch, connected, supported, enabled, epoch]);
  if (!deviceId) return { snapshot: local, loaded: localLoaded, error: "" };
  if (connection?.authorization === "revoked") return { ...empty, loaded: true };
  if (enabled === false || connection?.snapshot.teamCollaborationHasTeams === false)
    return {
      ...empty,
      loaded: true,
      snapshot: { ...empty.snapshot, bindings: remote.snapshot.bindings },
    };
  if (!connected)
    return { ...remote, error: t("团队所在电脑暂未连接", "The team computer is offline") };
  if (!supported)
    return {
      ...empty,
      error: connection?.snapshot.capabilities?.includes("approval_only_v1")
        ? t("当前连接未授权团队操作", "This connection has no team access")
        : t(
            "请更新目标电脑上的 Lumo 以使用远程团队",
            "Update Lumo on the target computer to use remote teams",
          ),
    };
  return remote;
}

export function useTeamManagementScopes() {
  const localEnabled = useTeamCollaboration((state) => state.snapshot.enabled);
  const computers = useComputerWorkspace((state) => state.computers);
  const remote = useSyncExternalStore(devices.subscribe, () =>
    JSON.stringify(
      computers
        .filter(({ id, authorized }) => {
          const connection = devices.snapshotFor(id);
          return (
            authorized !== false &&
            connection?.authorization !== "revoked" &&
            connection?.snapshot.capabilities?.includes(teamWorkspaceCapability) &&
            connection.snapshot.teamCollaborationEnabled === true &&
            connection.snapshot.teamCollaborationHasTeams === true
          );
        })
        .map(({ id }) => id),
    ),
  );
  const ids: string[] = JSON.parse(remote);
  return localEnabled ? ["local", ...ids] : ids;
}

export function sourceTeamTaskId(id: string | undefined, deviceId?: string) {
  if (!id || !deviceId) return id;
  const reference = computerReference(id);
  if (!reference || reference.deviceId !== deviceId)
    throw Error(t("任务属于另一台电脑", "The task belongs to another computer"));
  return reference.id;
}

useComputerWorkspace.subscribe(({ computers }, { computers: previous }) => {
  for (const old of previous) {
    if (
      computers.some(
        (computer) =>
          computer.id === old.id &&
          computer.authorized !== false &&
          computer.computerId === old.computerId,
      )
    )
      continue;
    requests.delete(old.id);
    useRemoteTeams.setState(({ byDevice }) => {
      const next = { ...byDevice };
      delete next[old.id];
      return { byDevice: next };
    });
  }
});
