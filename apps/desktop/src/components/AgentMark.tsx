import { Avatar } from "./Avatar";
import type { Agent } from "../lib/types";
export function AgentMark({
  agent,
  size = 32,
}: {
  agent?: Agent;
  size?: number;
}) {
  if (agent?.avatar)
    return <Avatar avatar={agent.avatar} name={agent.name} size={size} />;
  return (
    <span
      className="agent-mark"
      style={{
        width: size,
        height: size,
        background: agent?.color || "#6b6b6b",
        fontSize: size * 0.45,
      }}
    >
      {agent?.id === "codex"
        ? "⌘"
        : agent?.id === "claude"
          ? "✳"
          : agent?.name[0] || "B"}
    </span>
  );
}
