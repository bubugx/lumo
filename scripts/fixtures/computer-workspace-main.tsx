// Isolated QA: production App, registry, encrypted protocol and source RPCs.
// Only native storage/files and the external agent are controlled fixtures.
import { createRoot } from "react-dom/client";
import { App } from "../../apps/desktop/src/App";
import { useHub, patchSession } from "../../apps/desktop/src/lib/store";
import { initial } from "../../apps/desktop/src/lib/hub-defaults";
import { useTaskInbox } from "../../apps/desktop/src/lib/task-inbox";
import { devices } from "../../apps/desktop/src/lib/devices";
import { createRemote } from "../../apps/desktop/src/lib/remote";
import { referenceBlock } from "../../apps/desktop/src/lib/text-references";
import {
  initComputerWorkspace,
  openComputerSession,
  refreshComputerIndex,
  setComputerScope,
  useComputerWorkspace,
} from "../../apps/desktop/src/lib/computer-workspace";
import { initializeTheme, useTheme } from "../../apps/desktop/src/lib/theme";
import { pairingLink, encryptPacket, decryptPacket } from "@lumo/protocol";
import "../../apps/desktop/src/styles.less";
import "../../apps/desktop/src/theme.less";
import "../../packages/ui/style.less";

const role = new URL(location.href).searchParams.get("host") || "A";
const origin = location.origin;
const config = await fetch(`${origin}/qa-config?host=${role}`).then((response) => response.json());
const storage = new Map<string, string>();
const calls: any[] = [];
const now = Date.now();
const testAccount = "00000000-0000-4000-8000-000000000001";
const session = (id: string, name: string, approval = false) => ({
  id,
  name,
  mode: "single",
  status: approval ? "approval" : "completed",
  started: true,
  workspaceId: "same-project",
  agentId: "codex",
  profileId: "",
  nativeIds: {},
  roleIds: [],
  created: now - 30000,
  ...(role === "C" && id === "same-session"
    ? {
        queuedMessages: [
          {
            id: "queued-private",
            role: "user",
            hostQueued: true,
            queueRevision: 1,
            time: now,
            blocks: [{ id: "queued-text", type: "text", text: "C 的排队正文" }],
          },
        ],
      }
    : {}),
  messages: [
    {
      id: "user-" + id,
      role: "user",
      time: now - 25000,
      blocks: [
        { id: "text", type: "text", text: "检查这台电脑上的任务与成果，并等待确认后继续。" },
      ],
    },
    {
      id: "reply-" + id,
      role: "assistant",
      name: "Codex",
      time: now - 20000,
      runId: "run-1",
      status: approval ? "approval" : "completed",
      blocks: [
        {
          id: "reply",
          type: "text",
          text: `已完成 ${role} 的检查。隐藏正文关键词：跨机索引验证。\n\n- 会话保留在原电脑\n- 跟进消息与审批在原会话处理\n- [验收说明](result.md)`,
        },
      ],
      artifacts: [{ name: "验收说明.md", path: "result.md" }],
      ...(approval
        ? {
            approval: {
              id: "approve-1",
              title: "确认下一步",
              question: true,
              input: {
                questions: [
                  {
                    id: "next",
                    question: "请选择下一步",
                    options: [{ label: "继续检查" }, { label: "先整理结果" }],
                  },
                ],
              },
            },
          }
        : {}),
    },
  ],
  permissionMode: "ask",
});
const draft = {
  title: `${role} 的待跟进任务`,
  instruction: "在原电脑核对结果并跟进后续事项",
  note: "验证用合成任务",
  projectRequired: false,
  requiredParameters: [],
  workspaceId: "same-project",
  agentId: "codex",
  profileId: "",
  permissionMode: "ask",
  parameters: {},
};
const inbox: any[] = [
  {
    ...draft,
    id: "same-task",
    state: "pending",
    stage: "ready",
    revision: 1,
    source: { kind: "manual", id: "qa", name: "手动", eventId: "qa" },
    createdAt: now - 10000,
    updatedAt: now - 5000,
  },
  {
    ...draft,
    id: "approval-task",
    title: `${role} 的执行待确认`,
    state: "started",
    stage: "running",
    revision: 2,
    runId: "run-1",
    sessionId: "approval",
    executionStatus: "approval",
    executionWaiting: "question",
    source: { kind: "manual", id: "qa", name: "手动", eventId: "qa-2" },
    createdAt: now - 20000,
    updatedAt: now,
  },
];
const inboxPage = () => ({
  items: inbox,
  total: inbox.length,
  counts: { pending: 1, started: 1, dismissed: 0 },
});
const text = "# 验收说明\n\n" + "原电脑的完整成果内容。\n".repeat(5000);
const native = async (command: string, args: any = {}) => {
  calls.push({ role, command, args });
  if (command === "desktop_device_info")
    return { id: `qa-computer-${role}`, name: role === "A" ? "当前 Mac" : `工作电脑 ${role}` };
  if (command === "device_controller_storage") {
    if (args.action === "read") return storage.get(args.key) || null;
    if (args.action === "write") storage.set(args.key, args.value);
    if (args.action === "remove") storage.delete(args.key);
    return;
  }
  if (command === "task_inbox_list") return inboxPage();
  if (command === "task_inbox_get") {
    const delay = (globalThis as any).__computerQA?.taskGetDelay;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    return inbox.find((item) => item.id === args.id);
  }
  if (command === "task_inbox_update") {
    const item = inbox.find((item) => item.id === args.id);
    if (!item || item.revision !== args.revision) throw Error("任务已更新，请重新读取。");
    Object.assign(item, args.draft, { revision: item.revision + 1 });
    return { ...item };
  }
  if (command === "task_inbox_action") {
    const request = args.request;
    const item = inbox.find((item) => item.id === request.id);
    if (!item || item.revision !== request.revision) throw Error("任务已更新，请重新读取。");
    item.revision++;
    return { ...item };
  }
  if (command === "session_deliveries") return { items: [], total: 0 };
  if (command === "read_preview_page")
    return {
      data: text.slice(args.offset, args.offset + 2000),
      bytes: text.length,
      revision: "fixture-v1",
      nextOffset: args.offset + 2000 < text.length ? args.offset + 2000 : null,
    };
  if (command === "read_workspace_diff") return { text: "+ 已在源电脑核对\n", nextOffset: null };
  if (command === "discover_agent_models")
    return [
      {
        id: "source-model",
        name: `${role} 的模型`,
        isDefault: true,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["medium", "high", "ultra"].map((reasoningEffort) => ({
          reasoningEffort,
        })),
      },
      {
        id: "alternate-model",
        name: `${role} 的备用模型`,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium"].map((reasoningEffort) => ({
          reasoningEffort,
        })),
      },
    ];
  if (command === "agent_commands") return [];
  if (command === "workspace_files" || command === "list_workspace_files") return [];
  if (command === "provider_profiles" || command === "terminal_list") return [];
  if (command === "project_git_info") return { repository: false };
  if (command === "session_directory") return "/qa/project";
  return null;
};
(globalThis as any).__computerNative = native;
useHub.setState({
  ...initial,
  ready: true,
  page: "workbench",
  activeSession: "same-session",
  activeWorkspace: "same-project",
  tool: null,
  workspaces: [{ id: "same-project", name: "Lumo 工作区", path: `/qa/${role}/project` }],
  sessions: [
    session("same-session", "核对项目进展"),
    session("approval", "确认下一步", true),
    ...(role === "A" ? [] : [session("unlinked", "整理检查范围", true)]),
  ] as any,
  detections: [{ id: "codex", installed: true }],
  providerInstances: [{ id: testAccount, agentId: "codex", name: "验收账号", createdAt: now }],
  profiles: [],
  resources: [],
  plugins: [],
  schedules: [
    {
      id: "same-schedule",
      name: `${role} 的每日检查`,
      prompt: "核对项目进展。" + "检查结果内容\n".repeat(500) + "正文关键词排程验证",
      agentId: "codex",
      profileId: "",
      workspaceId: "same-project",
      permissionMode: "ask",
      frequency: "daily",
      time: "09:00",
      intervalMinutes: 60,
      nextRun: now + 86400000,
      enabled: false,
      runs: [],
    },
  ],
  init: async () => {},
  save: async () => {},
  detect: async () => {},
  send: async (message: string, _files: any[], options: any) => {
    const session = useHub.getState().sessions.find((session) => session.id === options.sessionId);
    calls.push({
      command: "send_fixture",
      sessionId: options.sessionId,
      reasoningEffort: session?.reasoningEffort,
      contextIds: session?.contextIds,
    });
    patchSession(options.sessionId, (current) => ({
      ...current,
      status: "completed",
      messages: [
        ...current.messages,
        {
          id: options.clientMessageId,
          role: "user",
          blocks: [
            { id: "t", type: "text", text: message },
            ...(options.textReferences || []).map(referenceBlock),
          ],
          time: Date.now(),
        },
        {
          id: crypto.randomUUID(),
          role: "assistant",
          name: "Codex",
          status: "completed",
          time: Date.now(),
          blocks: [{ id: "t", type: "text", text: `已在 ${role} 收到：${message}` }],
        },
      ],
    }));
  },
  approve: async (message: any) => {
    const sessionId = useHub
      .getState()
      .sessions.find((session) => session.messages.some((item) => item.id === message.id))!.id;
    patchSession(sessionId, (current) => ({
      ...current,
      status: "completed",
      messages: current.messages.map((message) => ({
        ...message,
        approval: undefined,
        status: message.role === "assistant" ? "completed" : undefined,
      })),
    }));
  },
} as any);
if (role === "B") {
  const long = session("long-session", "阅读完整执行记录");
  long.messages[1].blocks[0].text =
    "完整执行记录\n" + "分页内容\n".repeat(14000) + "记录末尾已取回";
  useHub.setState({ sessions: [...useHub.getState().sessions, long as any] });
}
useTaskInbox.setState({ page: inboxPage(), error: "" });
initializeTheme();
const qa: any = {
  hub: useHub,
  devices,
  computers: useComputerWorkspace,
  calls,
  role,
  seedParity() {
    const base = session("parity-session", "会话交互对照");
    const messages = Array.from({ length: 96 }, (_, index) => ({
      ...base.messages[1],
      id: `parity-message-${index + 1}`,
      runId: undefined,
      artifacts: undefined,
      fileChanges:
        index === 95
          ? Array.from({ length: 65 }, (_, file) => ({
              path: `source-${file + 1}.txt`,
              status: "M",
            }))
          : undefined,
      blocks: [{ id: "t", type: "text", text: `会话历史第 ${index + 1} 条` }],
    }));
    useHub.setState({
      sessions: [...useHub.getState().sessions, { ...base, messages }] as any,
      activeSession: "parity-session",
      resources: [
        {
          id: "project-skill",
          name: "项目核对 Skill",
          path: `/qa/${role}/project/.lumo/skills/qa/SKILL.md`,
          content: "复核项目范围内的工作。",
          kind: "skill",
        },
        {
          id: "outside-skill",
          name: "另一个项目的 Skill",
          path: `/qa/${role}/other/.lumo/skills/qa/SKILL.md`,
          content: "",
          kind: "skill",
        },
      ],
      scan: async () => {},
    } as any);
  },
  setScope: setComputerScope,
  open: openComputerSession,
  async connect(host = "B") {
    const item = config.hosts[host];
    const id = await devices.connect(
      pairingLink(config.relay, item.pair.room, item.pair.mobileToken, item.key),
    );
    return id;
  },
  async refresh(id: string) {
    await refreshComputerIndex(id, true);
  },
  setTheme(theme: string) {
    useTheme.getState().set({ mode: theme as any, base: "dark", accent: "#718a78" });
  },
};
(globalThis as any).__computerQA = qa;
if (role === "A") {
  await initComputerWorkspace();
  createRoot(document.getElementById("root")!).render(<App initialOnboarding={false} />);
} else {
  const host = config.hosts[role];
  const remote = createRemote("desktop-qa-" + role);
  remote.useRemote.setState({ approved: true });
  const socket = new WebSocket(config.relay.replace("http", "ws") + "/v1/relay");
  qa.socket = socket;
  const send = (value: any) =>
    socket.send(
      JSON.stringify({
        type: "packet",
        payload: encryptPacket(host.key, host.pair.room, value, (n) =>
          crypto.getRandomValues(new Uint8Array(n)),
        ),
      }),
    );
  const sourceSnapshot = async () => ({
    ...(await remote.dispatchRemote({ type: "request", method: "snapshot", args: {} })),
    device: { id: `qa-computer-${role}`, name: `工作电脑 ${role}` },
  });
  socket.onopen = () =>
    socket.send(
      JSON.stringify({
        type: "auth",
        role: "desktop",
        room: host.pair.room,
        token: host.pair.desktopToken,
      }),
    );
  socket.onmessage = async (event) => {
    const packet = JSON.parse(event.data);
    if (packet.type === "ready") {
      qa.hostReady = true;
      return;
    }
    if (packet.type !== "packet") return;
    const request = decryptPacket(host.key, host.pair.room, packet.payload);
    if (request.type === "hello") {
      send({ type: "consent", allowed: true });
      send({ type: "snapshot", result: await sourceSnapshot() });
    }
    if (request.type === "request") {
      calls.push({ role, method: request.method, args: request.args });
      try {
        if (request.method === "message_history" && qa.holdHistory) {
          await new Promise<void>((resolve) => {
            qa.releaseHistory = resolve;
          });
        }
        if (request.method === "send_message" && qa.holdSend) {
          const error = await new Promise<string | undefined>((resolve) => {
            qa.releaseSend = resolve;
          });
          qa.releaseSend = undefined;
          if (error) throw Error(error);
        }
        let result = await remote.dispatchRemote(request as any);
        if (request.method === "snapshot")
          result = { ...result, device: { id: `qa-computer-${role}`, name: `工作电脑 ${role}` } };
        send({ type: "response", id: request.id, result });
      } catch (error) {
        send({ type: "response", id: request.id, error: String(error) });
      }
    }
  };
  qa.push = async () => send({ type: "snapshot", result: await sourceSnapshot() });
  qa.revoke = () => send({ type: "consent", allowed: false });
  document.body.textContent = `Isolated source ${role} — controlled agent and native storage fixture`;
}
qa.ready = true;
