export * from "@lumo/protocol/activity";

import type { ToolBlock } from "./types";
import { activityLabel, isToolActivity as protocolToolActivity } from "@lumo/protocol/activity";
import { isSubagentDetailActivity } from "./subagents";
export function isToolActivity(block: ToolBlock) {
  return !isSubagentDetailActivity(block) && protocolToolActivity(block);
}
export function isTerminalActivity(block: ToolBlock) {
  try {
    const data = JSON.parse(block.text);
    return (
      data.type === "commandExecution" ||
      /^(bash|shell|terminal|exec_command|run_command)$/i.test(
        String(data.tool || data.name || block.title),
      )
    );
  } catch {
    return activityLabel(block).kind === "command";
  }
}
