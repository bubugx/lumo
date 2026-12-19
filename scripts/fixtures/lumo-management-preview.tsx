import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../apps/desktop/src/App.tsx";
import { useHub } from "../../apps/desktop/src/lib/store.ts";
import { initializeTheme } from "../../apps/desktop/src/lib/theme.ts";
import "../../apps/desktop/src/styles.less";
import "../../apps/desktop/src/theme.less";
import "../../apps/desktop/src/pet.less";
import "../../apps/desktop/src/onboarding.less";
import "../../apps/desktop/src/quick-starts.less";
import "../../apps/desktop/src/motion.less";
import "../../packages/ui/style.less";
initializeTheme();
const now = Date.now(),
  msg = (id, role, text, runId) => ({
    id,
    role,
    name: role === "user" ? "你" : "Lumo",
    time: now,
    runId,
    status: role === "assistant" ? "completed" : undefined,
    blocks: [{ id: id + "-body", type: "text", text }],
  });
const parent = {
  id: "qa-lumo",
  kind: "lumo",
  name: "Lumo",
  renamed: true,
  workspaceId: "",
  agentId: "codex",
  profileId: "",
  mode: "single",
  roleIds: [],
  status: "completed",
  nativeIds: {},
  created: now,
  messages: [
    msg("qa-user", "user", "帮我完善任务看板筛选，并查一下项目的路由入口在哪里。"),
    msg(
      "qa-reply",
      "assistant",
      "我已安排两项工作：任务看板筛选由项目工程师实现，持续跟进测试与验收；路由入口由项目分析师在一次性会话中检查，已经完成。普通问答、创建角色和定时计划等简单事项我会直接处理。",
      "qa-dispatch-turn",
    ),
  ],
};
const work = (id, name, kind, status, roleId) => ({
  id,
  name,
  workspaceId: "qa-project",
  agentId: roleId === "qa-analyst" ? "claude" : "codex",
  profileId: "",
  mode: "single",
  roleIds: [roleId],
  status,
  nativeIds: {},
  created: now,
  lumoDelegation: {
    parentSessionId: parent.id,
    sourceRunId: "qa-dispatch-turn",
    sourceMessageId: "qa-user",
    kind,
    roleId,
  },
  messages: [
    msg(id + "-user", "user", name),
    msg(
      id + "-answer",
      "assistant",
      status === "completed"
        ? "已检查项目路由，入口集中在 routes.ts，已核对调用位置。无需修改项目文件。"
        : "正在实现筛选条件，并补充筛选和空列表验证。",
      id + "-run",
    ),
  ],
});
useHub.setState({
  ready: true,
  init: async () => {},
  notice: "",
  sessions: [
    parent,
    work("qa-child-task", "完善任务看板筛选", "task", "thinking", "qa-engineer"),
    work("qa-child-query", "查找项目路由入口", "session", "completed", "qa-analyst"),
  ],
  activeSession: parent.id,
  activeWorkspace: "",
  page: "workbench",
  sidebarCollapsed: true,
  activityFloatEnabled: true,
  petEnabled: false,
  roles: [
    {
      id: "qa-engineer",
      name: "项目工程师",
      identity: "适合复杂需求实现、重构与自动化验证",
      agentId: "codex",
      profileId: "",
      color: "#587963",
    },
    {
      id: "qa-analyst",
      name: "项目分析师",
      identity: "适合一次性代码问题、结构分析和解释",
      agentId: "claude",
      profileId: "",
      color: "#c67b57",
    },
  ],
  workspaces: [{ id: "qa-project", name: "产品工作台", path: "/qa/product-workbench" }],
  detections: [
    { id: "codex", installed: true },
    { id: "claude", installed: true },
  ],
  lumoSettings: { instructions: "明确的事项直接推进，交付前提供验证证据。" },
});
createRoot(document.getElementById("root")).render(
  React.createElement(App, { initialOnboarding: false }),
);
