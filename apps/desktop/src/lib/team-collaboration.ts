import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  emptyCollaboration,
  type CollaborationCommandInput,
  type CollaborationState,
  type CollaborationTask,
  type CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { call, desktop, uid } from "./bridge";
import { t } from "./i18n";

export type TeamCommand = CollaborationCommandInput;
export type TeamCommandReceipt = {
  result: { teamId: string; taskId?: string; messageId?: string; expires?: number };
  state: CollaborationState;
  inviteCode?: string;
};

export const useTeamCollaboration = create<{
  snapshot: CollaborationState;
  loaded: boolean;
  version: number;
  selectedTeamId?: string;
  requestedView?: "members";
  chatRequest?: { teamId: string; deviceId?: string; messageId?: string };
}>(() => ({
  snapshot: emptyCollaboration(),
  loaded: false,
  version: 0,
}));

export { teamsWithAccess } from "@lumo/protocol/team-collaboration";

export function openTeamChat(teamId: string, deviceId?: string, messageId?: string) {
  useTeamCollaboration.setState({ chatRequest: { teamId, deviceId, messageId } });
}

export function changesTeamMembership(action: TeamCommand["action"]) {
  return action === "join" || action === "create-team" || action === "leave-team";
}

let initialized: Promise<void> | undefined;
let request = 0;

function publishSnapshot(snapshot: CollaborationState) {
  useTeamCollaboration.setState((state) => ({
    snapshot,
    loaded: true,
    version: state.version + 1,
  }));
}

export async function refreshCollaboration(refreshNow = false) {
  if (!desktop) return;
  const sequence = ++request;
  const snapshot = await call<CollaborationState>("team_collaboration_state", { refreshNow });
  if (sequence === request) publishSnapshot(snapshot);
}

export function initCollaboration() {
  if (!desktop) return Promise.resolve();
  initialized ??= listen("team-collaboration-changed", () => {
    void refreshCollaboration().catch(() => {});
  })
    .then(async (unlisten) => {
      try {
        await refreshCollaboration();
      } catch (error) {
        unlisten();
        throw error;
      }
    })
    .catch((error: unknown) => {
      initialized = undefined;
      throw error;
    });
  return initialized;
}

export async function setCollaborationEnabled(enabled: boolean) {
  await call("team_collaboration_set_enabled", { enabled });
  await refreshCollaboration();
}

export async function sendTeamCommand(
  input: TeamCommand,
  localId?: string,
  commandId: string = uid(),
) {
  if (!desktop) throw new Error(t("请在桌面端打开团队协作", "Open Teams in the desktop app"));
  const result = await call<TeamCommandReceipt>("team_collaboration_command", {
    request: { ...input, commandId },
    localId,
  });
  if (changesTeamMembership(input.action)) {
    // Membership commands return the committed snapshot even if the follow-up read is unavailable.
    publishSnapshot(result.state);
    void refreshCollaboration().catch(() => {});
  } else {
    await refreshCollaboration().catch(() => {});
  }
  return result;
}

// Older Hosts have separate group and type fields. A named group takes precedence.
export function teamTaskGroup(task: Pick<CollaborationTask, "group" | "type">) {
  return task.group || task.type || "";
}

export function teamTaskGroupLabel(group: string) {
  return group || t("无分组", "Ungrouped");
}

export function canChangeTeamTaskGroup(task: CollaborationTask, memberId: string) {
  return (
    !!memberId && !task.summaryOnly && (task.assigner === memberId || task.assignee === memberId)
  );
}

export function teamTaskGroups(team: CollaborationTeam, tasks: CollaborationTask[]) {
  const groups = new Set(team.groups);
  for (const task of tasks) {
    if (task.teamId !== team.id) continue;
    const label = teamTaskGroup(task);
    if (label) groups.add(label);
  }
  return [...groups];
}

export function teamTaskGroupFields(team: CollaborationTeam, selected: string, previousType = "") {
  // Write inherited type names in the field that already defines them on the team,
  // so a mixed-version owner can still validate the assignment.
  if (selected && !team.groups.includes(selected) && team.types.includes(selected)) {
    return { group: "", type: selected };
  }
  return { group: selected, type: selected ? previousType : "" };
}

export function collaborationStageName(stage: CollaborationTask["stage"], assignee?: string) {
  switch (stage) {
    case "offered":
      return assignee === "" ? t("未分派", "Unassigned") : t("待接收", "Awaiting acceptance");
    case "clarify":
      return t("待澄清", "Clarifying");
    case "ready":
      return t("待执行", "Ready");
    case "running":
      return t("执行中", "In progress");
    case "review":
      return t("待审核", "In review");
    case "done":
      return t("已完成", "Done");
  }
}

export const sharedTaskKey = (id: string) => `shared:${id}`;
export const isSharedTaskKey = (id: string) => id.startsWith("shared:");
export function sharedInboxItem(task: CollaborationTask, state: CollaborationState): TaskInboxItem {
  const team = state.teams.find((team) => team.id === task.teamId);
  return {
    id: sharedTaskKey(task.id),
    revision: task.revision,
    title: task.title,
    instruction: task.instruction,
    agentId: "",
    profileId: "",
    workspaceId: "",
    parameters: {},
    note: "",
    permissionMode: "default",
    source: {
      kind: "team",
      id: task.teamId,
      eventId: task.id,
      name: team?.name || t("团队", "Team"),
    },
    state: "pending",
    stage: task.stage === "offered" ? "clarify" : task.stage,
    projectRequired: false,
    requiredParameters: [],
    createdAt: task.events[0]?.at || task.updatedAt,
    updatedAt: task.updatedAt,
  };
}
