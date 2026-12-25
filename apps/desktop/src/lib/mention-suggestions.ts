import { parseMcpDocument } from "./mcp-config";
import { resourceUnderRoots } from "./resource-scope";
import type { Resource } from "./types";

import type { MentionCandidate } from "@lumo/ui/mention-suggestions";
export { mentionGroup, mentionMatches, mentionPageSize } from "@lumo/ui/mention-suggestions";
export type { MentionCandidate, MentionSource } from "@lumo/ui/mention-suggestions";

export function resourceInScope(resource: Resource, ...roots: (string | undefined)[]) {
  return resourceUnderRoots(
    resource.path,
    roots.filter((root): root is string => !!root),
  );
}

export function resourceMentions(
  resources: Resource[],
  ...roots: (string | undefined)[]
): MentionCandidate[] {
  return resourceCandidates(resources.filter((resource) => resourceInScope(resource, ...roots)));
}

export function resourceCandidates(resources: Resource[]): MentionCandidate[] {
  return resources.flatMap((resource) => {
    const { id, name, kind, path, content } = resource;
    if (!["skill", "rule", "knowledge", "mcp"].includes(kind)) return [];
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
