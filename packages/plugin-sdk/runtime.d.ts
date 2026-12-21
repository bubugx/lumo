import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import type { NotificationRequest, TaskProposalRequest } from "./contracts.d.ts";

export interface PluginRuntime {
  invoke(method: "notifications.send", args: NotificationRequest): Promise<null>;
  invoke(method: "tasks.propose", args: TaskProposalRequest): Promise<TaskInboxItem>;
  invoke<T = any>(method: string, args?: Record<string, unknown>): Promise<T>;
  on(event: string, callback: (...args: any[]) => void): () => void;
  isRuntime?: boolean;
  tools?: { handle(command: string, handler: (...args: any[]) => unknown): () => void };
}
declare global {
  var lumo: PluginRuntime | undefined;
  interface Window {
    lumo: PluginRuntime;
  }
}
