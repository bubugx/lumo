import { Button } from "@lumo/ui";
import { Check } from "lucide-react";
import type { Agent, Detection } from "../lib/types";
import { AgentMark } from "./AgentMark";

export function DetectedAgents({
  detected,
  selectedId,
  busy,
  onSelect,
}: {
  detected: { agent: Agent; detection: Detection }[];
  selectedId: string;
  busy: boolean;
  onSelect: (agentId: string) => void;
}) {
  if (!detected.length) return null;
  return (
    <div className="setup-detected-list" role="group" aria-label="可选 Agent">
      {detected.map(({ agent, detection }) => {
        const selected = agent.id === selectedId;
        return (
          <Button
            key={agent.id}
            className="secondary setup-detected-agent"
            disabled={busy}
            aria-pressed={selected}
            onClick={() => {
              if (!selected) onSelect(agent.id);
            }}
          >
            <AgentMark agent={agent} size={24} />
            <span className="setup-detected-agent-copy">
              <strong>{agent.name}</strong>
              {detection.readiness === "unavailable" && <small>暂不可用</small>}
            </span>
            {selected && <Check size={14} aria-hidden="true" />}
          </Button>
        );
      })}
    </div>
  );
}
