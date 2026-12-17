import { createRoot } from "react-dom/client";
import { TaskInboxPage } from "../../apps/desktop/src/components/TaskInbox";
import { useHub } from "../../apps/desktop/src/lib/store";
import { call } from "../../apps/desktop/src/lib/bridge";
import { defaultTaskAutomation } from "../../apps/desktop/src/components/TaskAutomation";
import type { TaskInboxItem } from "../../packages/protocol/task-inbox";
import {
  taskInbox,
  createTaskInboxClient,
  refreshTaskInbox,
  useTaskInbox,
  useTaskAutomation,
} from "../../apps/desktop/src/lib/task-inbox";
import "../../apps/desktop/src/styles.less";
import "../../apps/desktop/src/theme.less";
import "../../packages/ui/style.less";

const now = Date.now();
let settings = {
  revision: 0,
  enabled: false,
  concurrency: 2,
  rules: "每轮核对验收要求",
  mentionIds: [],
  notificationChannelIds: [],
  columns: [],
  retentionDays: 7,
};
let items = [
  ["delete-task", "核对任务状态与操作", "ready"],
  ["clarify-task", "补充发布渠道", "clarify"],
  ["running-task", "整理需求验收记录", "running"],
  ["review-task", "移动端任务详情调整", "review"],
  ["done-task", "修复项目列表筛选", "done"],
].map(([id, title, stage]) => ({
  id,
  title,
  stage,
  instruction: "检查任务管理界面，保留实际验证结果",
  note: "",
  workspaceId: "project",
  agentId: "codex",
  profileId: "",
  permissionMode: "ask",
  parameters: {},
  revision: 1,
  state: ["ready", "clarify"].includes(stage) ? "pending" : "started",
  executionStatus: stage === "running" ? "running" : stage === "ready" ? undefined : "completed",
  executionLinked: true,
  sessionId: `session-${id}`,
  runId: `run-${id}`,
  source: { kind: "manual", id: "manual", name: "手动创建", eventId: id },
  projectRequired: false,
  requiredParameters: [],
  createdAt: now,
  updatedAt: now,
}));
const resources = [
  {
    id: "qa-skill",
    kind: "skill",
    name: "验收技能",
    path: "/fixture/shared/skills/qa/SKILL.md",
    content: "核对验收范围",
    enabled: false,
  },
  {
    id: "qa-rule",
    kind: "rule",
    name: "项目检查规则",
    path: "/fixture/shared/rules/qa.md",
    content: "保存验证结果",
    enabled: false,
  },
  {
    id: "qa-mcp",
    kind: "mcp",
    name: "文档工具",
    path: "/fixture/shared/mcp/qa.json",
    content: '{"mcpServers":{"docs":{"command":"echo","args":["qa"]}}}',
    enabled: false,
  },
];
const page = () => ({
  items,
  total: items.length,
  counts: {
    pending: items.filter((item) => item.state === "pending").length,
    started: items.filter((item) => item.state === "started").length,
    dismissed: 0,
  },
});
const writes: unknown[] = [];
const qa = {
  settings: () => settings,
  items: () => structuredClone(items),
  writes,
  invoke: async (command: string, args: any = {}) => {
    if (command === "task_automation_settings") return structuredClone(settings);
    if (command === "task_automation_save") {
      settings = { ...structuredClone(args.settings), revision: settings.revision + 1 };
      writes.push(settings);
      return settings;
    }
    if (command === "task_inbox_list") return structuredClone(page());
    if (command === "task_inbox_get")
      return structuredClone(items.find((item) => item.id === args.id));
    if (command === "notification_channels") return [];
    if (command === "task_inbox_action") {
      const entry = items.find((item) => item.id === args.request.id)!;
      if (entry.revision !== args.request.revision) throw Error("任务已更新，请刷新后再操作");
      if (args.request.action === "delete") items = items.filter((item) => item !== entry);
      if (args.request.action === "queue") {
        (entry as TaskInboxItem).automation = {
          ...defaultTaskAutomation(),
          ...(entry as TaskInboxItem).automation,
          columnId: args.request.note || undefined,
        };
        entry.revision += 1;
      }
      writes.push(args.request);
      return entry;
    }
    throw Error("Unexpected task management fixture command: " + command);
  },
};
(window as any).taskManagementQA = qa;
useHub.setState({
  ready: true,
  page: "inbox",
  sessions: [],
  workspaces: [{ id: "project", name: "Lumo", path: "/fixture/project" }],
  libraryRoot: "/fixture/shared",
  resources: resources as any,
  plugins: [],
  detections: [{ id: "codex", installed: true }],
  scan: async () => {},
  save: async () => {},
});
Object.assign(
  taskInbox,
  createTaskInboxClient({ request: call, refresh: refreshTaskInbox, synchronize: async () => {} }),
);
useTaskInbox.setState({ page: page() as any, error: "" });
useTaskAutomation.setState({ settings: settings as any, error: "" });
createRoot(document.getElementById("root")!).render(
  <div className="app-shell">
    <TaskInboxPage />
  </div>,
);
