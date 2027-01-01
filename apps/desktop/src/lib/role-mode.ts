import type { Detection, Role, Session } from "./types";
import { roleForConversation, type RoleRecordsState } from "./role-records";
import { t } from "./i18n";
import { inspectLaunchSelection, type LaunchState, type LaunchStatus } from "./launch-selection";

export const MANUAL_ROLE_MENTION_PREFIX = "role-assignment:";

export const mentionedRoleId = (id: string) =>
  id.startsWith(MANUAL_ROLE_MENTION_PREFIX) ? id.slice(MANUAL_ROLE_MENTION_PREFIX.length) : id;

export function taskExecutionRoleId(session: Session) {
  if (session.inboxId) return session.roleIds?.[0];
  if (session.lumoDelegation?.kind === "session") return session.lumoDelegation.roleId;
}

export function fixedConversationRoleId(session: Session, records?: RoleRecordsState) {
  if (session.mode === "single" && !session.kind && !session.inboxId && !session.lumoDelegation)
    return session.fixedRoleId || roleForConversation(records, session.id, session.workspaceId);
}

export function boundRoleId(session: Session, records?: RoleRecordsState) {
  return taskExecutionRoleId(session) || fixedConversationRoleId(session, records);
}

export function inspectRoleAssignment(state: LaunchState, role: Role): LaunchStatus {
  if (role.archivedAt)
    return {
      state: "unavailable",
      reason: t("角色已归档，请先恢复", "Restore the archived role first"),
    };
  return inspectLaunchSelection(state, role);
}

/** The role library is the dispatch pool. A conversation roster is only a
 * projection of participation, never an admission requirement. */
export function callableRoles(roles: Role[], detections: Pick<Detection, "id" | "installed">[]) {
  const installed = new Set(detections.filter((d) => d.installed).map((d) => d.id));
  return roles.filter((role) => !role.archivedAt && installed.has(role.agentId));
}

export function availableRoles(
  roles: Role[],
  detections: Pick<Detection, "id" | "installed">[],
  explicitRoleIds: string[] = [],
) {
  return callableRoles(roles, detections).filter(
    (role) => !role.automaticPaused || explicitRoleIds.includes(role.id),
  );
}

export function roleReadiness(role: Role, detections: Detection[]) {
  if (role.archivedAt) return t("已归档", "Archived");
  const detection = detections.find((item) => item.id === role.agentId);
  if (!detection?.installed) return t("Agent 待配置", "Agent setup required");
  if (detection.readiness === "login_required" && !role.profileId)
    return t("CLI 账号未登录", "CLI signed out");
  if (detection.readiness === "unavailable") return t("Agent 不可用", "Agent unavailable");
  if (role.automaticPaused)
    return t("自动调用已暂停 · 可 @ 指派", "Automatic assignment paused · Mention with @");
  return detection.readiness === "unknown"
    ? t("Agent 状态待核对", "Agent status unverified")
    : t("本机 Agent 已配置", "Local agent configured");
}
