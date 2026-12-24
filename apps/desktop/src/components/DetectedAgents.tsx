import { Button } from "@lumo/ui";
import { Check, RefreshCw } from "lucide-react";
import type { Agent, Detection } from "../lib/types";
import { AgentMark } from "./AgentMark";

export function DetectedAgents({
  agents,
  detections,
  selectedId,
  busy,
  onSelect,
  onRefresh,
}: {
  agents: Agent[];
  detections: Detection[];
  selectedId: string;
  busy: boolean;
  onSelect: (agentId: string) => void;
  onRefresh: () => void;
}) {
  const detected = agents.flatMap((agent) => {
    const detection = detections.find((item) => item.id === agent.id);
    return detection?.installed ? [{ agent, detection }] : [];
  });
  return (
    <div className="setup-detected">
      <div className="setup-agent-heading">
        <div>
          <strong>
            {detected.length ? `已检测到 ${detected.length} 个 Agent` : "连接一个 Agent"}
          </strong>
          <p>{detected.length ? "选择本次使用的执行工具" : "安装执行工具后，连接账号或模型"}</p>
        </div>
        <Button
          className="text-button"
          disabled={busy}
          onClick={onRefresh}
          aria-label="重新检测连接"
        >
          <RefreshCw size={15} className={busy ? "spin" : ""} />
        </Button>
      </div>
      {detected.length > 0 && (
        <div className="setup-detected-list" role="group" aria-label="已检测到的 Agent">
          {detected.map(({ agent, detection }) => {
            const selected = agent.id === selectedId;
            const status =
              detection.readiness === "ready"
                ? "连接已配置"
                : detection.readiness === "login_required"
                  ? "原生账号待连接"
                  : detection.readiness === "unavailable"
                    ? "工具暂不可用"
                    : "连接状态待确认";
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
                  <small>{status}</small>
                </span>
                {selected && <Check size={14} aria-hidden="true" />}
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
