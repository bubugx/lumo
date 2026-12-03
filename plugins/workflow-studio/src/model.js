import { CircleCheck, GitBranch, Layers3, Plug, SquarePen, UserRound } from "lucide-react";

export const types = {
  role: { label: "角色", icon: UserRound, description: "交给特定角色执行" },
  workflow: { label: "子工作流", icon: Layers3, description: "运行一条已保存的工作流" },
  tool: { label: "工具", icon: Plug, description: "交给 Agent 调用指定 MCP 工具" },
  review: { label: "审查", icon: GitBranch, description: "根据标准选择通过或返工" },
  custom: { label: "自定义", icon: SquarePen, description: "编写指令并交给 Agent 执行" },
};
export const nodeType = kind => types[kind] || types.custom;
export const endTypes = { finish: { name: "完成工作流", icon: CircleCheck }, stop: { name: "审查未通过", icon: GitBranch } };
export const portLabels = { next: "下一步", pass: "通过", fail: "未通过" };
export const resourceKeys = { skill: "skillIds", mcp: "mcpIds", knowledge: "knowledgeIds" };
export const resourceLabels = { skill: "Skill", mcp: "MCP", knowledge: "知识库" };

export function makeNode(kind, count) {
  return {
    id: crypto.randomUUID(), kind, name: nodeType(kind).label + "节点", prompt: "", roleId: "", agentId: "",
    skillIds: [], mcpIds: [], knowledgeIds: [], childId: "", outputKey: "", shareKey: "",
    tool: { resourceId: "", server: "", name: "" }, next: "", pass: "", fail: "",
    x: 46 + (count % 4) * 224, y: 148 + Math.floor(count / 4) * 172,
  };
}

export function createWorkflow() {
  const first = makeNode("custom", 0);
  return { version: 2, id: crypto.randomUUID(), name: "", description: "", start: first.id, maxSteps: 20, knowledgeIds: [], nodes: [first] };
}
