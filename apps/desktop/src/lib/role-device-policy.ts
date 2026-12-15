/** Role defaults narrow the session's remote dispatch scope. They never grant
 * device access and do not move a host-managed local task to another computer. */
export interface RoleDevicePolicy {
  allowedDeviceIds?: string[];
  preferredDeviceId?: string;
}

export interface RoleExecutionPolicy extends RoleDevicePolicy {
  configurationVersion: number;
}

export interface CurrentRoleDevicePolicy {
  execution?: RoleDevicePolicy;
  archivedAt?: number;
}

export function roleDeviceBlockReason(
  deviceId: string,
  launched?: RoleDevicePolicy,
  current?: CurrentRoleDevicePolicy,
) {
  if (current?.archivedAt) return "该角色已归档，不能派发新的电脑任务；已有执行仍可核对和取回";
  if (launched?.allowedDeviceIds && !launched.allowedDeviceIds.includes(deviceId))
    return "此电脑不在该次执行固定的角色可用电脑范围内，请检查角色配置";
  if (
    current?.execution?.allowedDeviceIds &&
    !current.execution.allowedDeviceIds.includes(deviceId)
  )
    return "该角色当前已不允许使用此电脑，请检查角色的可用电脑配置";
  return undefined;
}

export function roleDevicePreferenceNote(policy?: RoleDevicePolicy) {
  if (policy?.preferredDeviceId === "local")
    return "角色优先在本机执行；可按任务需要转派下列已授权电脑。本机任务不会自动迁移。";
  if (policy?.preferredDeviceId)
    return "角色首选电脑在可用时优先；用户本次明确指定的已授权电脑优先于偏好。";
  return "按任务需要选择当前会话已授权且符合角色范围的电脑。";
}

export function roleDeviceTargets<T extends { deviceId: string; enabled: boolean }>(
  targets: T[],
  launched?: RoleDevicePolicy,
  current?: CurrentRoleDevicePolicy,
  explicitDeviceIds: string[] = [],
): (T & { preferred: boolean; explicitlyRequested: boolean; rolePolicyNote: string })[] {
  const preferred = launched?.preferredDeviceId;
  const score = (id: string) => (explicitDeviceIds.includes(id) ? 2 : preferred === id ? 1 : 0);
  return targets
    .filter(
      (target) => target.enabled && !roleDeviceBlockReason(target.deviceId, launched, current),
    )
    .map((target) => ({
      ...target,
      preferred: preferred === target.deviceId,
      explicitlyRequested: explicitDeviceIds.includes(target.deviceId),
      rolePolicyNote: roleDevicePreferenceNote(launched),
    }))
    .sort((a, b) => score(b.deviceId) - score(a.deviceId));
}
