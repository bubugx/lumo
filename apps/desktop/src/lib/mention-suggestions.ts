import { parseMcpDocument } from "./mcp-config";
import type { Resource } from "./types";

export type MentionCandidate = {
  id: string;
  name: string;
  kind?: string;
  color?: string;
  description?: string;
  keywords?: string;
  avatar?: string;
};

export type MentionSource = {
  id: string;
  label: string;
  search: (query: string, offset: number, limit: number) => Promise<MentionCandidate[]>;
};

export const mentionPageSize = 3;

export function mentionGroup(item: MentionCandidate) {
  if (item.id.startsWith("action:")) return "添加";
  if (item.id.startsWith("file:") || item.id.startsWith("directory:")) return "项目文件与目录";
  if (item.id.startsWith("command:")) return "Agent 命令";
  switch (item.kind) {
    case "lumo":
      return "Lumo 能力指南";
    case "workflow":
      return "工作流";
    case "team":
      return "团队协作";
    case "device":
      return "协作电脑";
    case "requirement":
      return "需求文档";
    case "knowledge":
      return "知识库";
    case "skill":
      return "技能";
    case "mcp":
      return "MCP";
    case "rule":
      return "规则";
    default:
      return "成员";
  }
}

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

export function mentionMatches(item: MentionCandidate, query: string) {
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase();
  const searched = normalize([item.name, item.keywords].filter(Boolean).join(" "));
  return normalize(query.trim())
    .split(/\s+/)
    .every((term) => searched.includes(term));
}
