import { parseMcpDocument } from "./mcp-config";
import type { Resource } from "./types";

import type { MentionCandidate } from "@lumo/ui/mention-suggestions";
export { mentionGroup, mentionMatches, mentionPageSize } from "@lumo/ui/mention-suggestions";
export type { MentionCandidate, MentionSource } from "@lumo/ui/mention-suggestions";

export function resourceInScope(resource: Resource, ...roots: (string | undefined)[]) {
  const normalize = (path: string) =>
    path
      .replaceAll("\\", "/")
      .replace(/^\/\/\?\//, "")
      .replace(/\/+$/, "");
  const path = normalize(resource.path);
  return roots.some((root) => root && path.startsWith(normalize(root) + "/"));
}

export function resourceMentions(
  resources: Resource[],
  ...roots: (string | undefined)[]
): MentionCandidate[] {
  return resources.flatMap((resource) => {
    const { id, name, kind, path, content } = resource;
    if (
      !["skill", "rule", "knowledge", "mcp"].includes(kind) ||
      !resourceInScope(resource, ...roots)
    )
      return [];
    let servers: string[] = [];
    if (kind === "mcp") {
      try {
        servers = Object.keys(parseMcpDocument(content).mcpServers);
      } catch {
        return [];
      }
    }
    const description =
      kind === "skill"
        ? "引用技能"
        : kind === "mcp"
          ? servers.join(" · ")
          : kind === "knowledge"
            ? "引用知识库"
            : "引用任务规则";
    return [
      { id: "resource:" + id, name, kind, description, keywords: [path, ...servers].join(" ") },
    ];
  });
}
