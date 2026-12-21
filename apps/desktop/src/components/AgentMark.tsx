import { Bot } from "lucide-react";
import { Avatar } from "./Avatar";
import type { Agent } from "../lib/types";

const brandedAgents = new Set([
  "antigravity",
  "claude",
  "cline",
  "codebuddy",
  "codex",
  "cursor",
  "deveco",
  "dsh",
  "gemini",
  "hermes",
  "kimi",
  "kiro",
  "omp",
  "openclaude",
  "opencode",
  "pi",
  "qwen",
  "zcode",
]);

export function AgentMark({
  agent,
  size = 32,
}: {
  agent?: Pick<Agent, "id" | "name"> & Partial<Pick<Agent, "color" | "avatar">>;
  size?: number;
}) {
  if (agent?.avatar) return <Avatar avatar={agent.avatar} name={agent.name} size={size} />;
  if (agent && brandedAgents.has(agent.id)) {
    return (
      <img
        className="agent-mark agent-brand-mark"
        src={`/agent-logos/${agent.id}.png`}
        width={size}
        height={size}
        style={{
          width: size,
          height: size,
          objectFit: "contain",
          borderRadius: size * 0.15,
          background: agent.id === "pi" ? "#fff" : undefined,
        }}
        alt=""
        draggable={false}
      />
    );
  }
  return (
    <span
      className="agent-mark"
      style={{
        width: size,
        height: size,
        background: "var(--hover)",
        color: "var(--muted)",
      }}
    >
      <Bot size={Math.round(size * 0.65)} aria-hidden="true" />
    </span>
  );
}
