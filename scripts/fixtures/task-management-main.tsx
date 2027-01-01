import { createRoot } from "react-dom/client";
import { TaskInboxPage } from "../../apps/desktop/src/components/TaskInbox";
import { TaskTray } from "../../apps/desktop/src/components/TaskTray";
import { useHub } from "../../apps/desktop/src/lib/store";
import { call } from "../../apps/desktop/src/lib/bridge";
import { defaultTaskAutomation } from "../../apps/desktop/src/components/TaskAutomation";
import { openRoleTaskDraft, openRoleTasks } from "../../apps/desktop/src/lib/role-task-navigation";
import { revealHistoryMessage, useMessageFocus } from "../../apps/desktop/src/lib/message-focus";
import { useTeamCollaboration } from "../../apps/desktop/src/lib/team-collaboration";
import type { TaskInboxItem } from "../../packages/protocol/task-inbox";
import type { CollaborationTask } from "../../packages/protocol/team-collaboration";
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
const admission = scenarios.has("admission");
const sessionLinks = scenarios.has("session-links");
const manualReview = scenarios.has("manual-review");
const sessionRecovery = scenarios.has("session-recovery");
const queueFocus = scenarios.has("role-queue-focus");
const teamRoles = scenarios.has("team-roles");
const teamFilter = scenarios.has("team-filter");
const unassignedRoles = scenarios.has("unassigned-roles");
const roleView = scenarios.has("roles") || queueFocus || teamRoles;
let settings = {
  revision: 0,
  enabled: false,
  concurrency: 2,
  rules: "每轮核对验收要求",
  mentionIds: [],
  notificationChannelIds: [],
  columns: roleView ? [{ id: "release-qa", name: "发布验收" }] : [],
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
if (roleView) {
  settings.enabled = true;
  Object.assign(
    items.find((item) => item.id === "delete-task")!,
    {
      automation: {
        roleMode: "specified",
        roleId: "qa-role",
        columnId: "release-qa",
        dependencies: [],
        rules: "",
      },
      manualDispatch: true,
    },
  );
  Object.assign(
    items.find((item) => item.id === "running-task")!,
    {
      management: { role: { id: "release-role", name: "发布工程师", version: 1 } },
    },
  );
  const external = linkSessions[1].messages[1];
  Object.assign(external, { roleId: "qa-role", name: "测试工程师" });
  linkSessions[1].messages.push(
    {
      id: "earlier-review-request",
      role: "user",
      name: "你",
      time: now + 1,
      directRoleIds: ["qa-role"],
      blocks: [{ id: "earlier-review-text", type: "text", text: "确认历史验收项" }],
    },
    {
      id: "earlier-review-result",
      role: "assistant",
      name: "测试工程师",
      roleId: "qa-role",
      time: now + 2,
      runId: "earlier-review-run",
      status: "completed",
      roleExecution: { configurationVersion: 1, userMessageId: "earlier-review-request" },
      blocks: [],
    },
  );
  linkSessions[1].queuedMessages = [
    {
      id: "next-role-message",
      role: "user",
      name: "你",
      time: now,
      blocks: [{ id: "next-role-request", type: "text", text: "复核发布清单" }],
      directRoleIds: ["qa-role"],
      hostQueued: true,
      queueRevision: 1,
    },
  ];
  Object.assign(
    items.find((item) => item.id === "review-task")!,
    {
      note: "原会话私有补充",
      automation: { roleMode: "specified", roleId: "review-role", dependencies: [], rules: "" },
      executionSite: {
        runId: "run-review-task",
        directory: "/host/worktrees/role-review",
        additionalDirectories: ["/host/worktrees/role-review-docs"],
        isolation: "worktree",
        locationSource: "launch",
        verification: { status: "completed", at: now, source: "run" },
      },
      management: {
        role: { id: "qa-role", name: "测试工程师", version: 1 },
        workspace: {
          path: "/fixture/project",
          source: "project",
          kind: "project",
          status: "ready",
          outputRoot: "/fixture/output",
        },
      },
    },
  );
}
if (admission) items = items.filter((item) => item.stage === "ready");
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
  if (scenarios.has("stopped"))
    Object.assign(items[0], { stage: "ready", executionStatus: "stopped" });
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
  sessionIds: () => useHub.getState().sessions.map(({ id }) => id),
  slotsFull: admission,
  openRoleTaskDraft,
  openRoleTasks,
  activeSession: () => useHub.getState().activeSession,
  activeRole: () => {
    const hub = useHub.getState();
    return hub.sessions.find(({ id }) => id === hub.activeSession)?.fixedRoleId;
  },
  roleFocus: () => useMessageFocus.getState(),
  focusQueuedRole: (id: string) => revealHistoryMessage(linkSessions[1].id, id, "queue"),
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
    if (command === "task_inbox_submit" || (roleView && command === "task_inbox_from_session")) {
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
        source: args.sessionId
          ? {
              kind: "agent",
              id: "source",
              name: "原会话",
              eventId: idempotencyKey,
              sessionId: args.sessionId,
            }
          : { kind: "manual", id: "manual", name: "手动创建", eventId: idempotencyKey },
        projectRequired: false,
        requiredParameters: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      items = [...items, entry];
      if (roleView) writes.push({ action: "submit", ...args });
      return structuredClone(entry);
    }
    if (command === "task_inbox_start" && roleView) {
      const entry = items.find((item) => item.id === args.id)!;
      Object.assign(entry, {
        revision: entry.revision + 1,
        state: "started",
        stage: "running",
        runId: "queued-role-turn",
        sessionId: "new-role-session",
        executionLinked: true,
        executionStatus: "queued",
        executionSite: {
          runId: "queued-role-turn",
          directory: "/host/role-start",
          additionalDirectories: [],
          isolation: "project",
          locationSource: "queue",
          verification: { status: "queued", at: now, source: "queue" },
        },
        management: { role: { id: "qa-role", name: "测试工程师", version: 1 } },
      });
      writes.push({ action: "start", ...args });
      return structuredClone(entry);
    }
    if (command === "task_inbox_start" && (sessionRecovery || admission)) {
      const entry = items.find((item) => item.id === args.id)!;
      writes.push({ action: "start", ...args });
      if (admission && entry.revision !== args.revision) throw Error("任务已更新，请刷新后重试");
      if (qa.slotsFull) throw Error("执行槽位已满，等待当前任务结束后继续");
      Object.assign(entry, {
        state: "started",
        executionLinked: true,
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
      const patch = args.action === "policy" ? { automation: args.draft.automation } : args.draft;
      Object.assign(entry, patch, { revision: entry.revision + 1 });
      writes.push({ action: args.action, id: args.id });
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
      if (args.request.action === "stop") {
        if (entry.runId !== args.request.runId) throw Error("执行轮次已更新");
        const site = (entry as TaskInboxItem).executionSite!;
        Object.assign(entry, {
          stage: "ready",
          revision: entry.revision + 1,
          executionStatus: "cancelled",
          executionSite: {
            ...site,
            verification: { status: "stopped", at: now + 1000, source: "control" },
          },
        });
      }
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
if (teamRoles || teamFilter) {
  const task: CollaborationTask = {
    id: "team-review",
    teamId: "release-team",
    title: "审核移动端任务详情",
    instruction: "核对任务与修复说明",
    group: "发布验收",
    type: "",
    createdBy: "manager",
    assigner: "manager",
    assignee: "worker",
    reviewer: "manager",
    stage: "review",
    revision: 1,
    updatedAt: now,
    deliveries: [],
    threads: [],
    events: [],
  };
  const releaseTeam = {
    id: task.teamId,
    name: "发布团队",
    groups: [task.group],
    types: [],
    members: [
      { id: "worker", name: "林晨", role: "member" as const, updatedAt: now },
      { id: "manager", name: "周晴", role: "owner" as const, updatedAt: now },
    ],
  };
  useTeamCollaboration.setState({
    loaded: true,
    version: 1,
    snapshot: {
      enabled: true,
      connected: true,
      memberId: "worker",
      tasks: [
        task,
        { ...task, id: "team-offer", title: "待接收的交付检查", stage: "offered" },
        {
          ...task,
          id: "team-unassigned",
          title: "待分派的发布验证",
          stage: "offered",
          assignee: "",
        },
        ...(teamFilter
          ? [
              {
                ...task,
                id: "support-task",
                teamId: "support-team",
                title: "排查支持请求",
                instruction: "",
                assignee: "manager",
                summaryOnly: true,
              },
            ]
          : []),
      ],
      teams: [
        releaseTeam,
        ...(teamFilter
          ? [
              { ...releaseTeam, id: "support-team", name: "支持团队" },
              { ...releaseTeam, id: "empty-team", name: "设计团队" },
              {
                ...releaseTeam,
                id: "disabled-team",
                name: "已停用团队",
                members: releaseTeam.members.map((member) => ({ ...member, accessDisabled: true })),
              },
            ]
          : []),
      ],
      bindings: [{ taskId: task.id, localId: "review-task", mode: "execution" }],
    },
  });
}
useHub.setState({
  ready: true,
  page: "inbox",
  inboxTeamId: teamRoles ? "release-team" : undefined,
  sessions: sessionLinks || manualReview || roleView ? linkSessions : [],
  workspaces: [{ id: "project", name: "Lumo", path: "/fixture/project" }],
  libraryRoot: "/fixture/shared",
  resources: resources as any,
  plugins: [],
  detections: [{ id: "codex", installed: true }],
  roles:
    roleView || unassignedRoles
      ? [
          {
            id: "qa-role",
            name: "测试工程师",
            agentId: "codex",
            profileId: "",
            identity: "验证任务",
            color: "#1774aa",
          },
          {
            id: "review-role",
            name: "验收工程师",
            agentId: "codex",
            profileId: "",
            identity: "完成独立验收",
            color: "#465bac",
          },
          {
            id: "release-role",
            name: "发布工程师",
            agentId: "codex",
            profileId: "",
            identity: "管理发布",
            color: "#3d7658",
          },
        ]
      : useHub.getState().roles,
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
    {queueFocus ? <TaskTray session={linkSessions[1]} /> : <TaskInboxPage />}
  </div>,
);
