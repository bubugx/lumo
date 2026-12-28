import type { PermissionMode } from "./native-wire";
export const scheduleSettingsKeys = [
  "name",
  "prompt",
  "outputTarget",
  "workspaceId",
  "agentId",
  "profileId",
  "nativeModel",
  "reasoningEffort",
  "permissionMode",
  "frequency",
  "time",
  "intervalMinutes",
  "weekdays",
  "monthDay",
  "exclusions",
  "notificationChannelIds",
  "mentionIds",
] as const;
export type ScheduleSettings = {
  name: string;
  prompt: string;
  outputTarget?: "result" | "task-inbox";
  workspaceId: string;
  agentId: string;
  profileId: string;
  nativeModel?: string;
  reasoningEffort?: string;
  permissionMode: PermissionMode;
  frequency: "once" | "daily" | "weekdays" | "weekly" | "monthly" | "interval";
  time: string;
  intervalMinutes: number;
  weekdays?: number[];
  monthDay?: number;
  exclusions?: import("./schedule-exclusions").ScheduleExclusion[];
  notificationChannelIds?: string[];
  mentionIds?: string[];
};
export const taskInboxOutputInstruction = `本计划的输出目标是任务收件箱。
本轮只检查、收集和提出待确认任务，不实施提案中的后续工作。
发现有证据的可执行工作时，通过 lumo_tools 搜索 task_inbox，加载 task_inbox_propose，为每个独立问题调用一次该工具。
填写稳定的 requestId、简明 title、可直接实施的 instruction 和发现依据 evidence；需要项目时设置 projectRequired=true，待补充参数使用 requiredParameters。
没有发现可执行工作时不提交任务，并在结果中说明。只有工具返回任务 id 才表示已进入收件箱；工具不可用或提交失败时，明确说明失败，不宣称已入队。
提交后只汇报接收结果，等待用户在电脑或手机确认后实施。`;
export interface NotificationReceipt {
  channelId: string;
  name: string;
  status: "sent" | "error" | "unknown";
  detail?: string | null;
  at: number;
}
export interface ScheduleNotification {
  channelIds: string[];
  state: "pending" | "sending" | "sent" | "error" | "unknown";
  receipts?: NotificationReceipt[];
  detail?: string;
}
export type RemoteSchedule = ScheduleSettings & {
  viewRevision?: string;
  timezone?: string;
  runsTotal?: number;
  promptTruncated?: boolean;
  id: string;
  enabled: boolean;
  nextRun: number;
  busy: boolean;
  revision: string;
  runs: {
    id: string;
    sessionId: string;
    started: number;
    status: string;
    detail?: string;
    dispatchState?: string;
    clearable?: boolean;
    resultAvailable: boolean;
    notification?: ScheduleNotification | null;
  }[];
};
