import { t as translate } from "../lib/i18n";
import { Button } from "@lumo/ui";
import { Check } from "lucide-react";
import type { Agent, Detection } from "../lib/types";
import { agentStatusText } from "../lib/agent-status-text";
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
        const missingComponent = !detection.installed && detection.desktopBundle;
        const needsLogin =
          !missingComponent &&
          (selected ? selectedNeedsLogin : detection.readiness === "login_required");
        return (
          <Button
            key={agent.id}
            className="secondary setup-detected-agent"
            disabled={busy}
            aria-pressed={selected}
            title={agentStatusText(detection.detail)}
            onClick={() => {
              if (!selected) onSelect(agent.id);
            }}
          >
            <AgentMark agent={agent} size={24} />
            <span className="setup-detected-agent-copy">
              <strong>{missingComponent ? detection.version || agent.name : agent.name}</strong>
              {missingComponent ? (
                <small>
                  {translate(
                    "已找到桌面版 · 需要连接组件",
                    "Desktop app found · Connection component required",
                  )}
                </small>
              ) : detection.readiness === "unavailable" ? (
                <small>{translate("暂不可用", "Unavailable")}</small>
              ) : null}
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
