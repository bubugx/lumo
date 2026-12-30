import { createRoot } from "react-dom/client";
import { TaskInboxPage } from "../../apps/desktop/src/components/TaskInbox";
import { useHub } from "../../apps/desktop/src/lib/store";
import { call } from "../../apps/desktop/src/lib/bridge";
import { defaultTaskAutomation } from "../../apps/desktop/src/components/TaskAutomation";
import type { TaskInboxItem } from "../../packages/protocol/task-inbox";
import type { Session } from "../../apps/desktop/src/lib/types";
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
const scenarios = new URLSearchParams(location.search);
const sessionLinks = scenarios.has("session-links");
const manualReview = scenarios.has("manual-review");
const sessionRecovery = scenarios.has("session-recovery");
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
  executionLinked: !["ready", "clarify"].includes(stage),
  sessionId: ["ready", "clarify"].includes(stage) ? undefined : `session-${id}`,
  runId: ["ready", "clarify"].includes(stage) ? undefined : `run-${id}`,
  source: { kind: "manual", id: "manual", name: "手动创建", eventId: id },
  projectRequired: false,
  requiredParameters: [],
  createdAt: now,
  updatedAt: now,
}));
const linkSessions = [
  {
    id: "existing-session",
    name: "开发者工具 · 已有跟进会话",
    mode: "single",
    workspaceId: "project",
    status: "idle",
  },
  {
    id: "other-session",
    name: "发布方案 · 对齐记录",
    mode: "single",
    workspaceId: "project",
    status: "idle",
  },
  {
    id: "archived-session",
    name: "旧归档会话",
    mode: "single",
    workspaceId: "project",
    status: "idle",
    archivedAt: now,
  },
  { id: "team-session", name: "团队会话", mode: "team", workspaceId: "project", status: "idle" },
].map((session) => ({
  ...session,
  agentId: "codex",
  profileId: "",
  permissionMode: "ask",
  roleIds: [],
  nativeIds: {},
  created: now,
  messages: [
    {
      id: `${session.id}-user`,
      role: "user",
      name: "你",
      time: now,
      blocks: [{ id: `${session.id}-body`, type: "text", text: "原会话正在跟进开发者工具问题" }],
    },
    {
      id: `${session.id}-assistant`,
      role: "assistant",
      name: "Codex",
      runId: `run-${session.id}`,
      status: "completed",
      time: now,
      blocks: [{ id: `${session.id}-result`, type: "text", text: "已有会话的检查与交付记录" }],
    },
  ],
})) as Session[];
if (manualReview)
  Object.assign(
    items.find((item) => item.id === "review-task")!,
    {
      executionStatus: "error",
      recordedStage: "review",
      recordedEvidence: "另行完成的交付已核对",
      sessionId: "existing-session",
      runId: "run-existing-session",
    },
  );
if (sessionLinks)
  items = items
    .filter((item) => ["delete-task", "clarify-task"].includes(item.id))
    .map((item) => ({
      ...item,
      executionLinked: false,
      sessionId: undefined,
      runId: undefined,
    })) as typeof items;
if (sessionRecovery) {
  items = items.filter((item) => item.id === "review-task");
  Object.assign(items[0], { executionSessionMissing: true });
}
if (scenarios.has("scrolling")) {
  for (const stage of ["clarify", "ready"]) {
    const sample = items.find((item) => item.stage === stage)!;
    items.push(
      ...Array.from({ length: 12 }, (_, index) => ({
        ...sample,
        id: `${stage}-scroll-${index + 1}`,
        title: `${sample.title} · 第 ${index + 1} 条窗口滚动验收任务，包含多行卡片内容`,
      })),
    );
  }
}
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
let finishMove: ((success: boolean) => void) | undefined;
const qa = {
  settings: () => settings,
  items: () => structuredClone(items),
  writes,
  failNextLink: false,
  failListReads: false,
  listReadFailures: 0,
  refreshTasks: refreshTaskInbox,
  holdNextMove: false,
  moveRequested: () => !!finishMove,
  finishMove: (success: boolean) => finishMove?.(success),
  publishTaskSnapshot: () => useTaskInbox.setState({ page: structuredClone(page()) as any }),
  invoke: async (command: string, args: any = {}) => {
    if (command === "task_automation_settings") return structuredClone(settings);
    if (command === "task_automation_save") {
      settings = { ...structuredClone(args.settings), revision: settings.revision + 1 };
      writes.push(settings);
      return settings;
    }
    if (command === "task_inbox_list") {
      if (qa.failListReads) {
        qa.listReadFailures++;
        throw Error("此次任务列表读取失败");
      }
      return structuredClone(page());
    }
    if (command === "task_inbox_get")
      return structuredClone(items.find((item) => item.id === args.id));
    if (command === "task_inbox_submit") {
      const { draft, idempotencyKey, clarificationRequired } = args.proposal;
      const entry = {
        ...draft,
        ...(scenarios.has("start-failure") && !draft.automation
          ? { automation: { ...defaultTaskAutomation(), roleMode: "direct" } }
          : {}),
        id: idempotencyKey,
        stage: clarificationRequired ? "clarify" : "ready",
        revision: 1,
        state: "pending",
        source: { kind: "manual", id: "manual", name: "手动创建", eventId: idempotencyKey },
        projectRequired: false,
        requiredParameters: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      items = [...items, entry];
      return structuredClone(entry);
    }
    if (command === "task_inbox_start" && sessionRecovery) {
      const entry = items.find((item) => item.id === args.id)!;
      Object.assign(entry, {
        revision: entry.revision + 1,
        sessionId: "replacement-session",
        runId: "replacement-run",
        stage: "running",
        executionStatus: "queued",
        executionSessionMissing: false,
      });
      useHub.setState({
        sessions: [
          {
            ...linkSessions[0],
            id: "replacement-session",
            name: entry.title,
            inboxId: entry.id,
            messages: [],
          },
        ],
      });
      writes.push({ action: "start", ...args });
      return structuredClone(entry);
    }
    if (command === "task_inbox_start" && scenarios.has("start-failure")) {
      writes.push({ action: "start", ...args });
      throw Error("已达到任务并发上限");
    }
    if (command === "notification_channels") return [];
    if (command === "host_skill_health") return { skills: [] };
    if (command === "task_inbox_update") {
      const entry = items.find((item) => item.id === args.id)!;
      Object.assign(entry, args.draft, { revision: entry.revision + 1 });
      writes.push({ action: "edit", id: args.id });
      return structuredClone(entry);
    }
    if (command === "task_inbox_action") {
      if (["clarify", "ready"].includes(args.request.action) && qa.holdNextMove) {
        qa.holdNextMove = false;
        const success = await new Promise<boolean>((resolve) => (finishMove = resolve));
        finishMove = undefined;
        if (!success) throw Error("此次移动未保存，请重试");
      }
      const entry = items.find((item) => item.id === args.request.id)!;
      if (entry.revision !== args.request.revision) throw Error("任务已更新，请刷新后再操作");
      if (args.request.action === "delete") items = items.filter((item) => item !== entry);
      if (["clarify", "ready"].includes(args.request.action)) {
        entry.stage = args.request.action;
        entry.revision++;
      }
      if (args.request.action === "accept") {
        if (entry.stage !== "review" || entry.runId !== args.request.runId)
          throw Error("执行轮次已更新，请重新查看交付后验收");
        entry.stage = "done";
        if ((entry as TaskInboxItem).recordedStage === "review")
          (entry as TaskInboxItem).recordedStage = "done";
        entry.revision++;
      }
      if (["mark-review", "mark-done"].includes(args.request.action)) {
        if (entry.stage !== "ready") throw Error("任务状态已改变");
        const stage = args.request.action === "mark-review" ? "review" : "done";
        entry.stage = stage;
        (entry as TaskInboxItem).recordedStage = stage;
        entry.revision++;
      }
      if (args.request.action === "reorder" || args.request.place) {
        items = items.filter((item) => item !== entry);
        const index = items.findIndex((item) => item.id === args.request.beforeId);
        items.splice(index < 0 ? items.length : index, 0, entry);
        items.forEach((task, order) => ((task as TaskInboxItem).order = order));
        if (args.request.action === "reorder") entry.revision++;
      }
      if (args.request.action === "queue") {
        (entry as TaskInboxItem).automation = {
          ...defaultTaskAutomation(),
          ...(entry as TaskInboxItem).automation,
          columnId: args.request.note || undefined,
        };
        entry.revision += 1;
      }
      if (args.request.action === "link-session") {
        if (qa.failNextLink) {
          qa.failNextLink = false;
          throw Error("会话已更新，请重新确认后关联");
        }
        const selected = linkSessions.find((session) => session.id === args.request.note)!;
        Object.assign(entry, args.request.draft, {
          state: "started",
          stage: "review",
          sessionId: selected.id,
          runId: `run-${selected.id}`,
          executionLinked: true,
          executionStatus: "completed",
          revision: entry.revision + 1,
        });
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
  sessions: sessionLinks || manualReview ? linkSessions : [],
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
