import { uiText } from "./locale-source.ts";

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
    case "a2a":
      return "A2A Agent";
    case "lumo":
      return "Lumo 统一管家";
    case "workflow":
      return "工作流";
    case "team-agent":
      return "成员智能体";
    case "team-task":
      return "团队任务";
    case "team-message":
      return "群消息";
    case "team-file":
      return "群附件";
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

const englishGroupLabels: Readonly<Record<string, string>> = {
  添加: "Add",
  项目文件与目录: "Project files and folders",
  "Agent 命令": "Agent commands",
  "Lumo 统一管家": "Lumo Assistant",
  工作流: "Workflows",
  团队协作: "Team collaboration",
  团队任务: "Team tasks",
  群消息: "Messages",
  群附件: "Shared files",
  成员智能体: "Member agents",
  协作电脑: "Paired computers",
  需求文档: "Requirements",
  知识库: "Knowledge",
  技能: "Skills",
  规则: "Rules",
  成员: "Members",
};

export function mentionGroupLabel(group: string) {
  return uiText(group, englishGroupLabels[group] ?? group);
}

export function mentionMatches(item: MentionCandidate, query: string) {
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase();
  const searched = normalize([item.name, item.keywords].filter(Boolean).join(" "));
  return normalize(query.trim())
    .split(/\s+/)
    .every((term) => searched.includes(term));
}
