import type { Locale } from "./index.ts";

interface PluginMetadata {
  name: string;
  description?: string;
}

const officialMetadata: Record<
  string,
  { zh: Required<PluginMetadata>; en: Required<PluginMetadata> }
> = {
  "lumo.agentplay": {
    zh: {
      name: "执行分析",
      description:
        "回放与分析所有 Lumo Agent 的执行轨迹，保留 AgentPlay 历史发现、统计洞察、健康分析、修复与自动调优能力。",
    },
    en: {
      name: "Execution Analytics",
      description:
        "Replay and analyze Lumo agent runs with AgentPlay history, usage insights, health analysis, repairs, and automatic tuning.",
    },
  },
  "lumo.deploy": {
    zh: {
      name: "部署空间",
      description: "连接服务器、管理部署环境与集群，让部署工程师执行部署和服务运维。",
    },
    en: {
      name: "Deployment Workspace",
      description:
        "Connect servers and manage environments and clusters for deployments and service operations.",
    },
  },
  "lumo.figma": {
    zh: {
      name: "Design",
      description: "在 Lumo 中创建、导入和编辑设计稿，与 Agent 一起编排图层、样式和设计系统。",
    },
    en: {
      name: "Design",
      description:
        "Create, import, and edit designs in Lumo. Work with agents on layers, styles, and design systems.",
    },
  },
  "lumo.git-workspace": {
    zh: {
      name: "代码托管",
      description:
        "打开项目 Git 工作区，查看提交图与差异、管理分支和合并请求，并为 Agent 提供仓库工具与执行记录。",
    },
    en: {
      name: "Git Workspace",
      description:
        "Open a project’s Git worktree, review commits and diffs, manage branches and merge requests, and give agents Git tools and execution history.",
    },
  },
  "lumo.knowledge-studio": {
    zh: {
      name: "知识空间",
      description:
        "把文档、网页和想法连接起来。导入知识、混合检索、追溯来源，并整理成可交给 Agent 的笔记。",
    },
    en: {
      name: "Knowledge Space",
      description:
        "Bring documents, web pages, and ideas together. Import knowledge, search with hybrid retrieval, trace sources, and prepare notes for agents.",
    },
  },
  "lumo.requirements": {
    zh: {
      name: "需求空间",
      description:
        "把需求、讨论与交付连接起来。产品角色撰写需求，团队围绕段落讨论，记录开发与验收的每次流转。",
    },
    en: {
      name: "Requirements Workspace",
      description:
        "Connect requirements, discussion, and delivery. Write requirements, discuss specific passages, and track each step through development and acceptance.",
    },
  },
  "lumo.skydive": {
    zh: {
      name: "Skydive 电脑操作",
      description:
        "原生电脑操作，支持语音指令、批量执行和仅后台执行；启用后优先接管 computer 工具。",
    },
    en: {
      name: "Skydive Computer Control",
      description:
        "Control your computer with voice commands and batch or background execution. When enabled, Skydive takes precedence for computer tools.",
    },
  },
  "lumo.team-console": {
    zh: {
      name: "团队执行台",
      description: "查看总调度、员工派工、任务流水线、模型连接、验收证据与最终交付。",
    },
    en: {
      name: "Team Console",
      description:
        "Review coordination, role assignments, task pipelines, model connections, acceptance evidence, and deliverables.",
    },
  },
  "lumo.workflow-studio": {
    zh: {
      name: "工作流",
      description: "通过 Agent 或画布编排工作流，从会话整理可复用的步骤，并通过 @ 运行。",
    },
    en: {
      name: "Workflows",
      description:
        "Build workflows with an agent or on the canvas, reuse steps from your conversations, and run them with an @ mention.",
    },
  },
};

// Callers opt in only for known built-in or official catalog content.
export function officialPluginMetadata(
  locale: Locale,
  id: string,
  metadata: PluginMetadata,
): PluginMetadata {
  if (locale === "zh-CN" || !Object.hasOwn(officialMetadata, id)) return metadata;
  const source = officialMetadata[id];
  return {
    name: metadata.name === source.zh.name ? source.en.name : metadata.name,
    description:
      metadata.description === source.zh.description ? source.en.description : metadata.description,
  };
}
