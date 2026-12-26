import { t as translate } from "../lib/i18n";
import type { Message } from "../lib/types";
import { agentHealthLabel } from "../lib/agent-health";
import { stoppedPendingRecord } from "@lumo/protocol/message-text";

/** Kept outside tool groups: a later commentary message must not hide a
 * provider outage or the effective settings of the still-running turn. */
export function AgentRunStatus({ message }: { message: Message }) {
  const configuration = message.agentConfiguration;
  const active = ["thinking", "approval"].includes(message.status || "");
  const health = active && agentHealthLabel(message) ? message.agentHealth : undefined;
  const stopped = stoppedPendingRecord(message);
  const awaiting = active && !message.blocks.some((b) => b.type === "text" && b.text.trim());
  if (!configuration?.model && !health && !awaiting) return null;
  return (
    <div className="agent-run-status">
      {configuration?.model && (
        <small className="execution-runtime-config">
          {configuration.model}
          {configuration.reasoningEffort
            ? translate(
                " · 思考深度 {0}",
                " • Depth of reflection {0}",
                configuration.reasoningEffort,
              )
            : ""}
        </small>
      )}
      {awaiting && !health && (
        <p className="execution-current" role="status">
          {message.agentReadyAt
            ? translate(
                "Agent 已连接，等待模型首段回复…",
                "AgentRunStatus · Agent connected, waiting for the model's first response…",
              )
            : translate("正在连接 Agent…", "AgentRunStatus Connecting Agent…")}
        </p>
      )}
      {health && (
        <p className="execution-current" role="status">
          {stopped ? `${agentHealthLabel(message)} · ` : ""}
          {health.detail}
          {!stopped && health.idleMs >= 1000
            ? translate(
                " · {0} 秒无新进展",
                " {0} seconds of no new progress.",
                Math.floor(health.idleMs / 1000),
              )
            : ""}
        </p>
      )}
    </div>
  );
}
