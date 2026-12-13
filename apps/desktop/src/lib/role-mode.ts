import type { Detection, Role } from "./types";

/** The role library is the dispatch pool. A conversation roster is only a
 * projection of participation, never an admission requirement. */
export function availableRoles(roles: Role[], detections: Pick<Detection, "id" | "installed">[]) {
  const installed = new Set(detections.filter((d) => d.installed).map((d) => d.id));
  return roles.filter((role) => installed.has(role.agentId));
}
