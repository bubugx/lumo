import type { Hub } from "./hub-types";
import { t } from "./i18n";
import type { Agent, Detection, Session } from "./types";

/** Conversation history is evidence of past use, not a native login check. */
export function agentConnectionStatus(
  agentId: string,
  detection: Detection | undefined,
  sessions: readonly Session[],
): { state: NonNullable<Detection["readiness"]> | "verified"; detail?: string } {
  const state = detection?.readiness || "unknown";
  if (
    detection?.installed &&
    state === "unknown" &&
    sessions.some((session) =>
      session.messages.some(
        (message) =>
          message.role === "assistant" &&
          message.agentId === agentId &&
          message.runId &&
          message.nativeKey?.startsWith(`${agentId}//`) &&
          !message.profileId &&
          !message.providerInstanceId &&
          !message.sendError &&
          !message.segmentClosed &&
          message.status === "completed" &&
          (message.agentVisibleProgressAt ||
            message.blocks.some(
              (block) => (block.type === "text" && block.text.trim()) || block.type === "tool",
            )),
      ),
    )
  )
    return {
      state: "verified",
      detail: t(
        "已在 Lumo 中成功完成对话。账号与模型设置由原生客户端管理。",
        "A conversation completed successfully in Lumo. The native client manages account and model settings.",
      ),
    };
  return { state, detail: detection?.detail };
}

export type AgentDiscovery = "pending" | "failed";

/** A refresh must not replace known results, including installed: false. */
export function initialAgentDiscovery(
  state: Pick<Hub, "detections" | "detecting" | "detectionFailed">,
): AgentDiscovery | undefined {
  if (state.detections.length) return;
  if (state.detecting) return "pending";
  if (state.detectionFailed) return "failed";
}

export function agentDiscoveryLabel(discovery?: AgentDiscovery) {
  if (discovery === "pending") return t("正在检测 Agent…", "Detecting agents…");
  if (discovery === "failed") return t("Agent 检测失败", "Agent detection failed");
}

/** Readiness belongs to the launch configuration that was actually probed. */
export function agentDetectionKey(agent: Agent) {
  return JSON.stringify([
    agent.id,
    agent.instanceId || "",
    agent.command,
    agent.args,
    agent.protocol,
    agent.a2a,
    Object.entries(agent.env || {}).sort(([a], [b]) => a.localeCompare(b)),
  ]);
}

export function currentAgentDetections(previous: Agent[], next: Agent[], detections: Detection[]) {
  const unchanged = new Set(
    next
      .filter((agent) =>
        previous.some((prior) => agentDetectionKey(prior) === agentDetectionKey(agent)),
      )
      .map((agent) => agent.id),
  );
  return detections.filter((detection) => unchanged.has(detection.id));
}

/** Merge concurrent refreshes and discard results from a replaced CLI configuration. */
export function createAgentDetector({
  agents,
  probe,
  publish,
  onFailure,
  setDetecting,
}: {
  agents: () => Agent[];
  probe: (agents: Agent[]) => Promise<Detection[]>;
  publish: (detections: Detection[]) => void;
  onFailure?: () => void;
  setDetecting: (detecting: boolean) => void;
}) {
  let pending: Promise<void> | undefined;
  let revision = 0;
  const key = (values: Agent[]) => JSON.stringify(values.map(agentDetectionKey).sort());
  return {
    // Installing a CLI or changing credentials doesn't change the configured command.
    // A scan already in progress must re-read the host before publishing its results.
    invalidate() {
      revision++;
    },
    refresh(): Promise<void> {
      if (pending) return pending;
      pending = Promise.resolve().then(async () => {
        try {
          setDetecting(true);
          for (;;) {
            const started = revision;
            const configured = agents();
            const fingerprint = key(configured);
            let results: Detection[];
            try {
              results = await probe(configured);
            } catch (error) {
              if (started !== revision) continue;
              throw error;
            }
            if (started !== revision || fingerprint !== key(agents())) continue;
            if (!Array.isArray(results))
              throw Error(
                t(
                  "无法读取 Agent 检测结果，请重新检测",
                  "Could not read agent detection results. Try again.",
                ),
              );
            const ids = new Set(configured.map((agent) => agent.id));
            publish(results.filter((result) => ids.has(result.id)));
            return;
          }
        } catch (error) {
          onFailure?.();
          throw error;
        } finally {
          pending = undefined;
          setDetecting(false);
        }
      });
      return pending;
    },
  };
}
