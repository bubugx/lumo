import {
  CircleCheck,
  GitBranch,
  Layers3,
  MessageCircleQuestion,
  Plug,
  SquarePen,
  UserRound,
} from "lucide-react";

export const types: Record<string, any> = {
  role: { label: "角色", icon: UserRound, description: "交给特定角色执行" },
  workflow: { label: "子工作流", icon: Layers3, description: "运行一条已保存的工作流" },
  tool: { label: "工具", icon: Plug, description: "交给 Agent 调用指定 MCP 工具" },
  ask: {
    label: "询问用户",
    icon: MessageCircleQuestion,
    description: "等待用户补充内容、确认或选择",
  },
  review: { label: "审查", icon: GitBranch, description: "根据标准选择通过或返工" },
  custom: { label: "自定义", icon: SquarePen, description: "编写指令并交给 Agent 执行" },
};
export const nodeType = (kind) => types[kind] || types.custom;
export const endTypes: Record<string, any> = {
  finish: { name: "完成工作流", icon: CircleCheck },
  stop: { name: "停止工作流", icon: GitBranch },
};
export const askModes: any[] = [
  { id: "text", name: "补充内容" },
  { id: "confirm", name: "执行确认" },
  { id: "choice", name: "条件选择（单选）" },
  { id: "multiple", name: "多选收集" },
];
export function portLabel(node, port) {
  if (port.startsWith("choice:"))
    return node.choices.find((option) => "choice:" + option.id === port)?.label || "未命名选项";
  if (port === "next") return node.kind === "ask" ? "已回答" : "下一步";
  return node.kind === "ask"
    ? port === "pass"
      ? "确认"
      : "拒绝"
    : port === "pass"
      ? "通过"
      : "未通过";
}
export const resourceKeys: Record<string, any> = {
  skill: "skillIds",
  mcp: "mcpIds",
  knowledge: "knowledgeIds",
};
export const resourceLabels: Record<string, any> = {
  skill: "Skill",
  mcp: "MCP",
  knowledge: "知识库",
};

export function makeNode(kind, count) {
  return {
    id: crypto.randomUUID(),
    kind,
    name: kind === "ask" ? "询问用户" : nodeType(kind).label + "节点",
    ...(kind === "ask" ? { askMode: "text" } : {}),
    prompt: "",
    roleId: "",
    agentId: "",
    skillIds: [],
    mcpIds: [],
    knowledgeIds: [],
    childId: "",
    outputKey: "",
    shareKey: "",
    tool: { resourceId: "", server: "", name: "" },
    next: "",
    pass: "",
    fail: "",
    x: 46 + (count % 4) * 224,
    y: 148 + Math.floor(count / 4) * 172,
  };
}

export function createWorkflow() {
  const first = makeNode("custom", 0);
  return {
    version: 2,
    id: crypto.randomUUID(),
    name: "",
    description: "",
    start: first.id,
    maxSteps: 20,
    knowledgeIds: [],
    nodes: [first],
  };
}
