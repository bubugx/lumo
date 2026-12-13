export * from "@lumo/protocol/activity";

import type { ToolBlock } from "./types";
import { activityLabel } from "@lumo/protocol/activity";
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
