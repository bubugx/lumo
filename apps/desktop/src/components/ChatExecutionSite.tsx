import { useEffect, useState } from "react";
import type { ExecutionSite } from "@lumo/protocol/execution-site";
import { call, desktop } from "../lib/bridge";
import { ExecutionSiteDetails } from "./ExecutionSiteDetails";

type AgentReceipt = {
  commandId: string;
  sessionId: string;
  kind: string;
  status: string;
  updatedAt: number;
};

function matchesRun(value: AgentReceipt | null, sessionId: string, runId: string) {
  return (
    value &&
    value.kind === "agent.run" &&
    value.sessionId === sessionId &&
    value.commandId === runId &&
    Number.isFinite(value.updatedAt) &&
    value.updatedAt > 0
  );
}

export function ChatExecutionSite({
  sessionId,
  runId,
  prepared,
  active,
  pendingStop,
}: {
  sessionId: string;
  runId: string;
  prepared?: Omit<ExecutionSite, "verification">;
  active: boolean;
  pendingStop: boolean;
}) {
  const [receipt, setReceipt] = useState<AgentReceipt | null>(null);
  useEffect(() => {
    if (!desktop) return;
    let mounted = true;
    let inFlight = false;
    async function read() {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await call<AgentReceipt | null>("host_command_receipt", { commandId: runId });
        if (mounted && next && matchesRun(next, sessionId, runId))
          setReceipt((previous) =>
            previous &&
            matchesRun(previous, sessionId, runId) &&
            previous.updatedAt >= next.updatedAt &&
            previous.status === next.status
              ? previous
              : next,
          );
      } catch {
        // Leave the last matching receipt visible when a host read fails.
      } finally {
        inFlight = false;
      }
    }
    void read();
    const timer = active ? setInterval(read, 2500) : undefined;
    return () => {
      mounted = false;
      if (timer !== undefined) clearInterval(timer);
    };
  }, [sessionId, runId, active, pendingStop]);

  const last = receipt && matchesRun(receipt, sessionId, runId) ? receipt : null;
  const location = prepared?.runId === runId ? prepared : undefined;
  const ran = last && ["running", "succeeded", "completed"].includes(last.status);
  const site: ExecutionSite = {
    runId,
    directory: location?.directory,
    additionalDirectories: location?.additionalDirectories || [],
    isolation: location?.isolation || "unknown",
    locationSource: location && ran ? "launch" : location?.locationSource,
    verification: last ? { status: last.status, at: last.updatedAt, source: "run" } : undefined,
  };
  const stopUnconfirmed = pendingStop && (!last || ["accepted", "running"].includes(last.status));
  return <ExecutionSiteDetails site={site} pendingStop={stopUnconfirmed} />;
}
