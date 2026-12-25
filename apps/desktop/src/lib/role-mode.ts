import type { Detection, Role } from "./types";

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
  if (role.archivedAt) return "已归档";
  const detection = detections.find((item) => item.id === role.agentId);
  if (!detection?.installed) return "Agent 待配置";
  if (detection.readiness === "login_required" && !role.profileId) return "CLI 账号未登录";
  if (detection.readiness === "unavailable") return "Agent 不可用";
  if (role.automaticPaused) return "自动调用已暂停 · 可 @ 指派";
  return detection.readiness === "unknown" ? "Agent 状态待核对" : "本机 Agent 已配置";
}
