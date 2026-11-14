import type { PermissionMode, Snapshot } from "./types";

export const isPermissionMode = (value: unknown): value is PermissionMode =>
  value === "ask" || value === "auto" || value === "full";
export const normalizePermissionMode = (value: unknown): PermissionMode =>
  isPermissionMode(value) ? value : "auto";

export function permissionPreference(saved: Partial<Snapshot>): PermissionMode {
  if (isPermissionMode(saved.defaultPermissionMode))
    return saved.defaultPermissionMode;
  // Older installations stored the choice only on the current conversation.
  const current = saved.sessions?.find((s) => s.id === saved.activeSession);
  return isPermissionMode(current?.permissionMode)
    ? current.permissionMode
    : "auto";
}
