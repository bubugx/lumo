import { localize } from "./mobile-copy";
import type { TaskInboxDraft } from "@lumo/protocol/task-inbox";
import type { Snapshot } from "./connection-types";

export type TaskModelSelection = Pick<
  TaskInboxDraft,
  "agentId" | "profileId" | "nativeModel" | "reasoningEffort"
>;

export function taskAgentPatch(current: TaskModelSelection, agentId: string) {
  return current.agentId === agentId
    ? {}
    : { agentId, profileId: "", nativeModel: undefined, reasoningEffort: undefined };
}

export function taskModelValue(current: TaskModelSelection) {
  return current.profileId
    ? `custom:${current.profileId}`
    : current.nativeModel
      ? `native:${current.nativeModel}`
      : "";
}

export function taskModelPatch(value: string) {
  return {
    profileId: value.startsWith("custom:") ? value.slice(7) : "",
    nativeModel: value.startsWith("native:") ? value.slice(7) : undefined,
    reasoningEffort: undefined,
  };
}

export function taskModelUnavailable(selection: TaskModelSelection, agents: Snapshot["agents"]) {
  const agent = agents.find((agent) => agent.id === selection.agentId);
  if (!agent)
    return localize(
      "执行器不可用，请重新选择执行器。",
      "The Executor is unavailable. Choose another Executor.",
    );
  if (selection.profileId && agent.customModels === false)
    return localize(
      "{1} 不支持自定义模型，请选择该 Agent 的模型或切换执行器。",
      "{1} does not support custom models. Use the Agent's model or choose another Executor.",
      agent.name,
    );
  return "";
}
