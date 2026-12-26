import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { Check } from "lucide-react";
import type { Agent, Detection } from "../lib/types";
import { AgentMark } from "./AgentMark";

export function DetectedAgents({
  detected,
  selectedId,
  selectedNeedsLogin,
  busy,
  onSelect,
}: {
  detected: { agent: Agent; detection: Detection }[];
  selectedId: string;
  selectedNeedsLogin: boolean;
  busy: boolean;
  onSelect: (agentId: string) => void;
}) {
  if (!detected.length) return null;
  return (
    <div
      className="setup-detected-list"
      role="group"
      aria-label={translate("可选 Agent", "Available agents")}
    >
      {detected.map(({ agent, detection }) => {
        const selected = agent.id === selectedId;
        const needsLogin = selected ? selectedNeedsLogin : detection.readiness === "login_required";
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
              {detection.readiness === "unavailable" && (
                <small>{translate("暂不可用", "Unavailable")}</small>
              )}
            </span>
            {needsLogin && (
              <span className="setup-detected-agent-tag">
                {translate("未登录", "Not signed in")}
              </span>
            )}
            {selected && <Check size={14} aria-hidden="true" />}
          </Button>
        );
      })}
    </div>
  );
}
