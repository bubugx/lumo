import { uiText as t } from "@lumo/ui/locale";
export const terminalStates = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);
export const statusNames: Record<string, any> = {
  get queued() {
    return t("等待中", "Queued");
  },
  get running() {
    return t("执行中", "Running");
  },
  get cancelling() {
    return t("取消中", "Cancelling");
  },
  get succeeded() {
    return t("已完成", "Completed");
  },
  get failed() {
    return t("失败", "Failed");
  },
  get cancelled() {
    return t("已取消", "Cancelled");
  },
  get timed_out() {
    return t("已超时", "Timed out");
  },
  get interrupted() {
    return t("已中断", "Interrupted");
  },
};
export const stageNames: Record<string, any> = {
  get development() {
    return t("开发", "Development");
  },
  get staging() {
    return t("预发布", "Staging");
  },
  get production() {
    return t("生产", "Production");
  },
};
export function serverLabel(server) {
  return server
    ? `${server.username}@${server.host}:${server.port}`
    : t("已移除的服务器", "Removed server");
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
  if (!s.name.trim() || !s.host.trim() || !s.username.trim())
    return t("请填写名称、地址和账号", "Enter a name, host, and username.");
  if (!Number.isInteger(Number(s.port)) || Number(s.port) < 1 || Number(s.port) > 65535)
    return t("SSH 端口需为 1–65535", "The SSH port must be between 1 and 65535.");
  if (!s.fingerprint)
    return t("请先获取并确认 SSH 主机指纹", "Fetch and verify the SSH host fingerprint first.");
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
