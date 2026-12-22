// Production App + task details + browser dock, with an isolated task service.
import { createRoot } from "react-dom/client";
import { App } from "../../apps/desktop/src/App";
import { useHub } from "../../apps/desktop/src/lib/store";
import { call } from "../../apps/desktop/src/lib/bridge";
import { useToolDock } from "../../apps/desktop/src/lib/tool-dock";
import {
  openWorkspaceBrowser,
  useTaskBrowser,
} from "../../apps/desktop/src/lib/browser-navigation";
import {
  taskInbox,
  createTaskInboxClient,
  refreshTaskInbox,
  useTaskInbox,
  useTaskAutomation,
} from "../../apps/desktop/src/lib/task-inbox";
import { initializeTheme, useTheme } from "../../apps/desktop/src/lib/theme";
import type { TaskInboxItem } from "../../packages/protocol/task-inbox";
import type { Session } from "../../apps/desktop/src/lib/types";
import "../../apps/desktop/src/styles.less";
import "../../apps/desktop/src/theme.less";
import "../../apps/desktop/src/motion.less";
import "../../packages/ui/style.less";

initializeTheme();
useTheme.getState().set({ mode: "light" });
const now = Date.now();
const documentUrl = (name: string) => `${location.origin}/qa/document?name=${name}`;
const tasks: TaskInboxItem[] = ["linked", "proposal", "other"].map((id) => ({
  id,
  title: id === "proposal" ? "待澄清的链接任务" : `任务链接检查 · ${id}`,
  instruction: `## 任务说明\n\n[打开需求文档](${documentUrl(id)})\n\n核对说明中的链接能在当前任务页查看。`,
  note: `补充说明：[打开补充资料](${documentUrl(`${id}-note`)})`,
  revision: 1,
  workspaceId: "project",
  agentId: "codex",
  profileId: "",
  permissionMode: "ask",
  parameters: {},
  state: id === "proposal" ? "pending" : "started",
  stage: id === "proposal" ? "clarify" : "review",
  executionStatus: id === "proposal" ? undefined : "completed",
  executionLinked: id !== "proposal",
  sessionId: id === "proposal" ? undefined : `${id}-session`,
  runId: id === "proposal" ? undefined : `run-${id}`,
  source: {
    kind: "manual",
    id: "manual",
    name: "手动创建",
    eventId: id,
    evidence: `来源记录：[打开来源链接](${documentUrl(`${id}-source`)})`,
  },
  projectRequired: false,
  requiredParameters: [],
  createdAt: now,
  updatedAt: now,
}));
const sessions = ["conversation", "linked-session", "other-session"].map((id) => ({
  id,
  name: id === "conversation" ? "当前会话保持不变" : `任务执行会话 · ${id}`,
  workspaceId: "project",
  agentId: "codex",
  profileId: "",
  mode: "single",
  roleIds: [],
  nativeIds: {},
  created: now,
  status: "idle",
  messages: [],
})) as Session[];
const settings = {
  revision: 0,
  enabled: false,
  concurrency: 2,
  rules: "",
  mentionIds: [],
  notificationChannelIds: [],
  columns: [],
  retentionDays: 7,
};
const page = {
  items: tasks,
  total: tasks.length,
  counts: { pending: 1, started: 2, dismissed: 0 },
};
const navigation: string[] = [];
useHub.subscribe((state, previous) => {
  if (state.page !== previous.page) navigation.push(state.page);
});
const qa = {
  hub: useHub,
  dock: useToolDock,
  browser: useTaskBrowser,
  openBrowser: openWorkspaceBrowser,
  theme: useTheme,
  navigation,
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    if (command === "task_automation_settings") return structuredClone(settings);
    if (command === "task_inbox_list") return structuredClone(page);
    if (command === "task_inbox_get")
      return structuredClone(tasks.find((task) => task.id === args.id));
    if (command === "task_inbox_timeline") return { entries: [], before: null };
    if (command === "host_skill_health") return { skills: [] };
    if (command === "session_current_directory") return "/fixture/project";
    if (command === "notification_channels" || command === "resource_inventory") return [];
    return null;
  },
};
(window as unknown as { taskBrowserQA: typeof qa }).taskBrowserQA = qa;
useHub.setState({
  ready: true,
  init: async () => {},
  save: async () => {},
  scan: async () => {},
  page: "inbox",
  activeSession: "conversation",
  activeWorkspace: "project",
  sessions,
  workspaces: [{ id: "project", name: "验证项目", path: "/fixture/project" }],
  agents: [
    {
      id: "codex",
      name: "Codex",
      command: "codex",
      args: [],
      protocol: "codex",
      env: {},
      description: "隔离验收",
      color: "#777",
    },
  ],
  detections: [{ id: "codex", installed: true }],
  plugins: [],
  schedules: [],
  sidebarCollapsed: true,
  tool: null,
  toolWidth: 480,
  petEnabled: false,
});
Object.assign(
  taskInbox,
  createTaskInboxClient({ request: call, refresh: refreshTaskInbox, synchronize: async () => {} }),
);
useTaskInbox.setState({ page, error: "" });
useTaskAutomation.setState({ settings, error: "" });
createRoot(document.getElementById("root")!).render(<App initialOnboarding={false} />);
