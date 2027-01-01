import { create } from "zustand";
import { computerReference } from "./computer-identity";
import { setComputerScope } from "./computer-workspace";
import { useHub } from "./store";

export type RoleTaskDraftTarget = {
  roleId: string;
  workspaceId?: string;
  workspaceIds?: string[];
  sourceSessionId?: string;
  sourceMessageId?: string;
  title?: string;
  instruction?: string;
};

type RoleTaskIntent =
  ({ kind: "draft" } & RoleTaskDraftTarget) | { kind: "roles"; roleId?: string };

export const useRoleTaskNavigation = create<{ intent?: RoleTaskIntent }>(() => ({}));

function open(intent: RoleTaskIntent) {
  const device = computerReference(intent.roleId)?.deviceId;
  setComputerScope("tasks", device || "local");
  useRoleTaskNavigation.setState({ intent });
  useHub.getState().update({ page: "inbox", inboxTeamId: undefined, inboxTargetId: undefined });
}

export function openRoleTaskDraft(target: RoleTaskDraftTarget) {
  open({ kind: "draft", ...target });
}

export function openRoleTasks(roleId?: string) {
  open({ kind: "roles", roleId });
}
