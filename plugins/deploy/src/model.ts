export const terminalStates = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);
export const statusNames: Record<string, any> = {
  queued: "等待中",
  running: "执行中",
  cancelling: "取消中",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
  timed_out: "已超时",
  interrupted: "已中断",
};
export const stageNames: Record<string, any> = {
  development: "开发",
  staging: "预发布",
  production: "生产",
};
export function serverLabel(server) {
  return server ? `${server.username}@${server.host}:${server.port}` : "已移除的服务器";
}
export function canRetry(job) {
  return terminalStates.has(job.status);
}
export function environmentMembers(environment, servers) {
  return (environment?.members || []).map((m) => ({
    ...m,
    server: servers.find((s) => s.id === m.serverId),
  }));
}
export function validateServer(s) {
  if (!s.name.trim() || !s.host.trim() || !s.username.trim()) return "请填写名称、地址和账号";
  if (!Number.isInteger(Number(s.port)) || Number(s.port) < 1 || Number(s.port) > 65535)
    return "SSH 端口需为 1–65535";
  if (!s.fingerprint) return "请先获取并确认 SSH 主机指纹";
  return "";
}

/** A delayed history response must never resurrect a completed job. Retry has a new ID. */
export function mergeJob(current, incoming) {
  if (
    current?.id === incoming.id &&
    terminalStates.has(current.status) &&
    !terminalStates.has(incoming.status)
  )
    return current;
  return { ...current, ...incoming };
}
