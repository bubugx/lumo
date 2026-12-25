import type { Agent, Detection } from "./types";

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
  setDetecting,
}: {
  agents: () => Agent[];
  probe: (agents: Agent[]) => Promise<Detection[]>;
  publish: (detections: Detection[]) => void;
  setDetecting: (detecting: boolean) => void;
}) {
  let pending: Promise<void> | undefined;
  const key = (values: Agent[]) => JSON.stringify(values.map(agentDetectionKey).sort());
  return {
    refresh(): Promise<void> {
      if (pending) return pending;
      pending = Promise.resolve()
        .then(async () => {
          setDetecting(true);
          for (;;) {
            const configured = agents();
            const fingerprint = key(configured);
            const results = await probe(configured);
            if (fingerprint !== key(agents())) continue;
            if (!Array.isArray(results)) throw Error("无法读取 Agent 检测结果，请重新检测");
            const ids = new Set(configured.map((agent) => agent.id));
            publish(results.filter((result) => ids.has(result.id)));
            return;
          }
        })
        .finally(() => {
          pending = undefined;
          setDetecting(false);
        });
      return pending;
    },
  };
}
