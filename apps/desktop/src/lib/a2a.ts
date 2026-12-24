import type { Agent } from "./types";
import type { A2aConnection } from "@lumo/protocol/native-wire";

export const A2A_MENTION = "a2a:";
export const defaultA2aConnection: A2aConnection = {
  url: "",
  version: "1.0",
  binding: "JSONRPC",
  streaming: false,
};

export function isLegacyA2aVersion(version: string) {
  return version.trim().startsWith("0.");
}

export function sameA2aEndpoint(saved: string, draft: string) {
  try {
    return new URL(saved).href === new URL(draft).href;
  } catch {
    return saved.trim() === draft;
  }
}

export function a2aAgentId(mentions: readonly string[] = []) {
  return mentions.find((id) => id.startsWith(A2A_MENTION))?.slice(A2A_MENTION.length);
}

export function a2aMentions(agents: Agent[]) {
  return agents.flatMap((agent) =>
    agent.protocol === "a2a" && agent.a2a
      ? [
          {
            id: A2A_MENTION + agent.id,
            kind: "a2a",
            name: agent.name,
            description: agent.description || "远端 A2A Agent",
          },
        ]
      : [],
  );
}
