import { uiText as t } from "@lumo/ui/locale";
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
  role: {
    get label() {
      return t("角色", "Role");
    },
    icon: UserRound,
    get description() {
      return t("交给特定角色执行", "Assign work to a specific role");
    },
  },
  workflow: {
    get label() {
      return t("子工作流", "Sub-workflow");
    },
    icon: Layers3,
    get description() {
      return t("运行一条已保存的工作流", "Run a saved workflow");
    },
  },
  tool: {
    get label() {
      return t("工具", "Tool");
    },
    icon: Plug,
    get description() {
      return t("交给 Agent 调用指定 MCP 工具", "Have an agent call a specific MCP tool");
    },
  },
  ask: {
    get label() {
      return t("询问用户", "Ask the user");
    },
    icon: MessageCircleQuestion,
    get description() {
      return t("等待用户补充内容、确认或选择", "Wait for input, confirmation, or a choice");
    },
  },
  review: {
    get label() {
      return t("审查", "Review");
    },
    icon: GitBranch,
    get description() {
      return t("根据标准选择通过或返工", "Pass or request rework based on the criteria");
    },
  },
  custom: {
    get label() {
      return t("自定义", "Custom");
    },
    icon: SquarePen,
    get description() {
      return t("编写指令并交给 Agent 执行", "Give an agent custom instructions");
    },
  },
};
export const nodeType = (kind) => types[kind] || types.custom;
export const endTypes: Record<string, any> = {
  finish: {
    get name() {
      return t("完成工作流", "Finish workflow");
    },
    icon: CircleCheck,
  },
  stop: {
    get name() {
      return t("停止工作流", "Stop workflow");
    },
    icon: GitBranch,
  },
};
export const askModes: any[] = [
  {
    id: "text",
    get name() {
      return t("补充内容", "Text response");
    },
  },
  {
    id: "confirm",
    get name() {
      return t("执行确认", "Confirmation");
    },
  },
  {
    id: "choice",
    get name() {
      return t("条件选择（单选）", "Single choice");
    },
  },
  {
    id: "multiple",
    get name() {
      return t("多选收集", "Multiple choice");
    },
  },
];
export function portLabel(node, port) {
  if (port.startsWith("choice:"))
    return (
      node.choices.find((option) => "choice:" + option.id === port)?.label ||
      t("未命名选项", "Untitled option")
    );
  if (port === "next") return node.kind === "ask" ? t("已回答", "Answered") : t("下一步", "Next");
  return node.kind === "ask"
    ? port === "pass"
      ? t("确认", "Confirm")
      : t("拒绝", "Decline")
    : port === "pass"
      ? t("通过", "Pass")
      : t("未通过", "Needs rework");
}
export const resourceKeys: Record<string, any> = {
  skill: "skillIds",
  mcp: "mcpIds",
  knowledge: "knowledgeIds",
};
export const resourceLabels: Record<string, any> = {
  skill: "Skill",
  mcp: "MCP",
  get knowledge() {
    return t("知识库", "Knowledge");
  },
};

export function makeNode(kind, count) {
  return {
    id: crypto.randomUUID(),
    kind,
    name:
      kind === "ask"
        ? t("询问用户", "Ask the user")
        : t("{0}节点", "{0} node", nodeType(kind).label),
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
