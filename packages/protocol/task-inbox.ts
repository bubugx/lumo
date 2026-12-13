import type { PermissionMode } from "./native-wire";

export type TaskInboxDraft = {
  title: string;
  instruction: string;
  note: string;
  workspaceId: string;
  agentId: string;
  profileId: string;
  permissionMode: PermissionMode;
  parameters: Record<string, string>;
};
export type TaskInboxSource = {
  kind: "manual" | "schedule" | "channel" | "mcp" | "agent" | "webhook" | "plugin";
  id: string;
  name: string;
  eventId: string;
  sessionId?: string;
  evidence?: string;
};
export type TaskInboxItem = TaskInboxDraft & {
  original?: TaskInboxDraft;
  id: string;
  revision: number;
  state: "pending" | "started" | "dismissed";
  source: TaskInboxSource;
  projectRequired: boolean;
  requiredParameters: string[];
  createdAt: number;
  updatedAt: number;
  sessionId?: string;
  runId?: string;
  executionStatus?: string;
  truncated?: boolean;
};
export type TaskInboxPage = {
  items: TaskInboxItem[];
  total: number;
  counts: Record<TaskInboxItem["state"], number>;
};
export const taskSourceLabel = (kind: TaskInboxSource["kind"]) =>
  ({
    manual: "手动添加",
    schedule: "定时检查",
    channel: "外部请求",
    mcp: "MCP 接口",
    agent: "会话提案",
    webhook: "Webhook",
    plugin: "插件提案",
  })[kind];
export function taskInboxMissing(
  item: TaskInboxDraft & { projectRequired: boolean; requiredParameters: string[] },
) {
  if (!item.title.trim()) return "请填写任务名称";
  if (!item.instruction.trim()) return "请填写任务说明";
  if (!item.agentId) return "请选择执行器";
  if (item.projectRequired && !item.workspaceId) return "请选择执行项目";
  const parameter = item.requiredParameters.find((key) => !item.parameters[key]?.trim());
  return parameter ? `请补充${parameter}` : "";
}
export function taskInboxStatus(item: TaskInboxItem) {
  if (item.state === "dismissed") return "已清理";
  if (item.state === "pending") return taskInboxMissing(item) ? "待补充" : "待确认";
  return (
    (
      {
        queued: "等待执行",
        running: "执行中",
        completed: "已完成",
        error: "执行失败",
        interrupted: "已中断",
        cancelled: "已停止",
        removed: "已取消",
      } as Record<string, string>
    )[item.executionStatus || ""] || "已发起"
  );
}
