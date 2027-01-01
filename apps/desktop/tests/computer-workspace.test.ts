import { beforeEach, expect, test, vi } from "vitest";
import type { SavedDevice, Snapshot } from "@lumo/protocol/remote-types";
import type { ScheduledTask, Session } from "../src/lib/types";
import { emptySnapshot } from "@lumo/protocol/device-channel";

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  call: vi.fn(),
  snapshots: new Map<string, any>(),
  listeners: new Set<() => void>(),
  records: [] as any[],
  storage: new Map<string, string>(),
  write: vi.fn(async (_key: string, _value: string) => {}),
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: false,
  call: mock.call,
  uid: () => crypto.randomUUID(),
  errorText: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  chooseDirectory: vi.fn(),
}));
vi.mock("../src/lib/device-storage", () => ({
  deviceRead: async (key: string) => mock.storage.get(key) || null,
  deviceWrite: mock.write,
  deviceRemove: async (key: string) => {
    mock.storage.delete(key);
  },
}));
vi.mock("../src/lib/devices", () => ({
  devices: {
    get state() {
      return { devices: mock.records };
    },
    snapshotFor: (id: string) => mock.snapshots.get(id),
    requestToDevice: mock.request,
    subscribe: (listener: () => void) => {
      mock.listeners.add(listener);
      return () => mock.listeners.delete(listener);
    },
    updateSnapshotFor: (id: string, snapshot: Snapshot) => {
      if (mock.snapshots.has(id)) mock.snapshots.set(id, { ...mock.snapshots.get(id), snapshot });
    },
  },
}));
import { useHub } from "../src/lib/store";
import {
  computerObjectId,
  computerReference,
  managedComputers,
  sourceObjectId,
  validComputerScope,
} from "../src/lib/computer-identity";
import {
  computerNavigation,
  computerRequest,
  initComputerWorkspace,
  refreshComputerIndex,
  setComputerScope,
  useComputerWorkspace,
} from "../src/lib/computer-workspace";
import { computerSessionIndex, computerExecutionToken } from "../src/lib/computer-session-index";
import { projectQueue } from "../src/lib/host-queue";
import { projectExecution } from "../src/lib/host-execution";
import {
  computerDraft,
  updateComputerDraft,
  useComputerDrafts,
  sendComputerMessage,
  retryComputerMessage,
  reconcileComputerMessage,
} from "../src/lib/computer-conversation";
import {
  clearComputerScheduledRuns,
  isComputerScheduledTaskBusy,
  readComputerSchedule,
  refreshComputerSchedules,
  runComputerScheduledTask,
  setComputerScheduledTaskEnabled,
  useComputerSchedules,
} from "../src/lib/computer-schedules";
import {
  mapComputerTask,
  computerTaskDraft,
  routedTaskInbox,
  useComputerTasks,
  computerTaskPageSnapshot,
  isComputerSessionExecution,
  refreshComputerTasks,
} from "../src/lib/computer-tasks";

const device = (id: string, extra = {}): SavedDevice =>
  ({
    id,
    name: `电脑 ${id}`,
    computerId: `host-${id}`,
    authorized: true,
    status: "connected",
    ...extra,
  }) as SavedDevice;
const snapshot = (extra = {}): Snapshot => ({
  ...emptySnapshot,
  capabilities: ["desktop_workspace_v1"],
  ...extra,
});
const summary = (id: string) => ({
  id,
  name: id,
  mode: "single",
  status: "idle",
  workspaceId: "same-project",
  agentId: "codex",
  created: 1,
  activity: 1,
});
const seed = useHub.getState();
beforeEach(() => {
  mock.request.mockReset();
  mock.call.mockReset();
  mock.write.mockReset();
  mock.write.mockImplementation(async (key, value) => {
    mock.storage.set(key, value);
  });
  mock.storage.clear();
  mock.snapshots.clear();
  mock.records = [device("B"), device("C")];
  for (const item of mock.records)
    mock.snapshots.set(item.id, { status: item.status, snapshot: snapshot() });
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) || null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  useComputerWorkspace.setState({
    computers: mock.records,
    indexes: {},
    active: undefined,
    scopes: { sessions: "local", tasks: "local", schedules: "local", teams: "local" },
  });
  useComputerDrafts.setState({ drafts: {} });
  useComputerTasks.setState({ pages: {} });
  useComputerSchedules.setState({ pages: {} });
  useHub.setState({ ...seed, sessions: [], schedules: [], save: vi.fn(async () => {}) });
});

test("remote tasks read the newest receipt when a notification arrives during a pending refresh", async () => {
  let finish!: (value: unknown) => void;
  const task = (stage: string, runId: string) => ({
    id: "task",
    revision: 7,
    state: "started",
    stage,
    runId,
    source: { kind: "manual" },
  });
  const page = (stage: string, runId: string) => ({
    items: [task(stage, runId)],
    total: 1,
    counts: { pending: 0, started: 1, dismissed: 0 },
  });
  mock.request
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    .mockResolvedValue(page("running", "continued"));
  const first = refreshComputerTasks("B");
  const updated = refreshComputerTasks("B");
  finish(page("review", "original"));
  await Promise.all([first, updated]);
  expect(mock.request).toHaveBeenCalledTimes(2);
  expect(useComputerTasks.getState().pages.B.page.items[0]).toMatchObject({
    id: computerObjectId("B", "task"),
    runId: "continued",
    stage: "running",
  });
  expect(useComputerTasks.getState().pages.C).toBeUndefined();
});

test("computer entry requires a known authorized other host, dedupes pairings, and retains offline access", () => {
  const records = [
    device("pending", { computerId: undefined }),
    device("self", { computerId: "me" }),
    device("revoked", { authorized: false }),
    device("phone", { computerId: undefined }),
    device("B", { status: "offline" }),
    device("B-duplicate", { computerId: "host-B" }),
  ];
  expect(managedComputers(records, "me").map((item) => item.id)).toEqual(["B-duplicate"]);
  expect(managedComputers([device("B", { status: "offline" })], "me")).toHaveLength(1);
  expect(validComputerScope("B", [])).toBe("local");
  expect(validComputerScope("all", [])).toBe("local");
  expect(managedComputers(records.slice(0, 4), "me")).toEqual([]);
});

test("startup clears a saved scope for an unavailable computer and later changes respect authorization", async () => {
  mock.records = [];
  mock.call.mockResolvedValue({ id: "me", name: "本机" });
  useComputerWorkspace.setState({
    computers: [],
    scopes: { sessions: "old-host", tasks: "all", schedules: "local", teams: "local" },
  });
  await initComputerWorkspace();
  expect(useComputerWorkspace.getState().computers).toEqual([]);
  expect(useComputerWorkspace.getState().scopes).toEqual({
    sessions: "local",
    tasks: "local",
    schedules: "local",
    teams: "local",
  });
  mock.records = [device("new-host")];
  mock.snapshots.set("new-host", { status: "offline", snapshot: snapshot() });
  mock.listeners.forEach((listener) => listener());
  expect(useComputerWorkspace.getState().scopes.sessions).toBe("local");
  setComputerScope("sessions", "new-host");
  mock.records = [device("new-host", { status: "offline" })];
  mock.listeners.forEach((listener) => listener());
  expect(useComputerWorkspace.getState().scopes.sessions).toBe("new-host");
  mock.records = [device("new-host", { status: "offline", authorized: false })];
  mock.listeners.forEach((listener) => listener());
  expect(useComputerWorkspace.getState().scopes.sessions).toBe("local");
  expect(useComputerWorkspace.getState().computers).toHaveLength(0);
});

test("overlapping source IDs stay distinct and async requests do not follow the browsing scope", async () => {
  const id = computerObjectId("B/电脑", "session/1");
  expect(computerReference(id)).toEqual({ deviceId: "B/电脑", id: "session/1" });
  expect(() => sourceObjectId(id, "C")).toThrow("另一台电脑");
  let finish!: (value: string) => void;
  mock.request.mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const reply = computerRequest("B", "send_message", { sessionId: "same" });
  setComputerScope("sessions", "C");
  finish("B accepted");
  expect(await reply).toBe("B accepted");
  expect(mock.request).toHaveBeenCalledWith("B", "send_message", { sessionId: "same" });
  useComputerWorkspace.setState({
    indexes: Object.fromEntries(
      ["B", "C"].map((id) => [
        id,
        {
          items: [summary("same")],
          complete: true,
          loading: false,
          version: "1",
          updated: 1,
          error: "",
        },
      ]),
    ),
  } as any);
  const navigation = computerNavigation("all", [], []);
  expect(new Set(navigation.sessions.map((item) => item.id)).size).toBe(2);
  expect(navigation.workspaces.map((item) => item.id)).toEqual([
    computerObjectId("B", "same-project"),
    computerObjectId("C", "same-project"),
  ]);
});

test("changing computer scope clears the open conversation and keeps a blank remote composer on its source", () => {
  useHub.setState({ activeSession: "local-chat", activeWorkspace: "local-project" });
  useComputerWorkspace.setState({ active: { deviceId: "B", sessionId: "old-chat" } });
  setComputerScope("sessions", "C");
  expect(useComputerWorkspace.getState().active).toEqual({ deviceId: "C", sessionId: "" });
  expect(useHub.getState().activeSession).toBe("");
  expect(useHub.getState().activeWorkspace).toBe("");
  useComputerWorkspace.setState({ active: { deviceId: "C", sessionId: "new-chat" } });
  setComputerScope("sessions", "C");
  expect(useComputerWorkspace.getState().active?.sessionId).toBe("new-chat");
  setComputerScope("tasks", "B");
  expect(useComputerWorkspace.getState().active?.sessionId).toBe("new-chat");
  setComputerScope("sessions", "local");
  expect(useComputerWorkspace.getState().active).toBeUndefined();
});

test("full session metadata pages exceed compact snapshots; cache is bounded and cannot reappear after revocation", async () => {
  const all = Array.from({ length: 650 }, (_, index) => summary(String(index)));
  mock.snapshots.set("B", {
    status: "connected",
    snapshot: snapshot({ sessionIndexVersion: "full" }),
  });
  mock.request.mockImplementation(async (_id, method, args) =>
    method === "session_index"
      ? { items: all.slice(args.offset, args.offset + 100), total: all.length, version: "full" }
      : null,
  );
  await refreshComputerIndex("B");
  expect(useComputerWorkspace.getState().indexes.B.items).toHaveLength(650);
  const cached = JSON.parse(mock.storage.get("workspace-index.B")!);
  expect(cached.items).toHaveLength(500);
  expect(cached.complete).toBe(false);
  expect(mock.request).toHaveBeenCalledTimes(7);
  useComputerWorkspace.setState({ indexes: {} });
  mock.write.mockImplementation(async (key, value) => {
    useComputerWorkspace.setState({ computers: [] });
    mock.storage.set(key, value);
  });
  await refreshComputerIndex("B", true);
  expect(mock.storage.has("workspace-index.B")).toBe(false);
});

test("source pagination retries a changing version and execution tokens distinguish newer runs", async () => {
  let page = 0;
  mock.request.mockImplementation(async (_id, method, args) => {
    expect(method).toBe("session_index");
    page++;
    return args.offset === 0
      ? { items: [summary("first")], total: 2, version: page < 3 ? "old" : "new" }
      : { items: [summary("second")], total: 2, version: "new" };
  });
  await refreshComputerIndex("B");
  expect(useComputerWorkspace.getState().indexes.B).toMatchObject({
    complete: true,
    version: "new",
  });
  expect(page).toBe(4);
  const base = {
    ...summary("source"),
    mode: "single",
    status: "thinking",
    messages: [
      { id: "m", role: "assistant", status: "thinking", runId: "run-1", blocks: [], time: 1 },
    ],
  } as unknown as Session;
  expect(computerExecutionToken(base)).toBe("run-1");
  expect(
    computerExecutionToken({ ...base, messages: [{ ...base.messages[0], runId: "run-2" }] }),
  ).toBe("run-2");
  const stableSessions = [base];
  const firstIndex = computerSessionIndex(stableSessions, 0, 1);
  expect(computerSessionIndex(stableSessions, 0, 1).version).toBe(firstIndex.version);
  expect(computerSessionIndex([{ ...base, name: "changed" }], 0, 1).version).not.toBe(
    firstIndex.version,
  );
  expect(firstIndex.items[0]).not.toHaveProperty("messages");
  expect(() => computerSessionIndex([base], -1)).toThrow();
});

test("cached session indexes follow store edits, host projections, order and deletion", () => {
  const session = useHub.getState().newSession()!;
  const original = useHub.getState().sessions;
  const first = computerSessionIndex(original);
  useHub.getState().update({ notice: "unrelated update" });
  expect(useHub.getState().sessions).toBe(original);
  expect(computerSessionIndex(original)).toEqual(first);

  useHub.getState().renameSession(session.id, "renamed");
  const renamed = useHub.getState().sessions;
  const renamedIndex = computerSessionIndex(renamed);
  expect(renamed).not.toBe(original);
  expect(renamedIndex.items[0].name).toBe("renamed");
  expect(renamedIndex.version).not.toBe(first.version);

  Object.freeze(renamed);
  Object.freeze(renamed[0]);
  Object.freeze(renamed[0].messages);
  const paused = projectQueue(renamed, {
    kind: "queue.paused",
    sessionId: session.id,
    sequence: 1,
    data: { reason: "paused" },
  });
  expect(paused).not.toBe(renamed);
  expect(computerSessionIndex(paused).items[0].queuePaused).toBe(true);
  expect(computerSessionIndex(paused).version).not.toBe(computerSessionIndex(renamed).version);
  const running = projectExecution(paused, {
    kind: "execution.turn",
    sessionId: session.id,
    data: {
      message: { id: "host-message", role: "assistant", status: "thinking", time: 2, blocks: [] },
    },
  });
  const runningIndex = computerSessionIndex(running);
  expect(runningIndex.items[0]).toMatchObject({ status: "thinking", messageTotal: 1, busy: true });
  expect(runningIndex.version).not.toBe(computerSessionIndex(paused).version);
  expect(computerSessionIndex(renamed)).toEqual(renamedIndex);

  const other = { ...session, id: "other" };
  const both = computerSessionIndex([...running, other]);
  expect(computerSessionIndex([other, ...running]).version).not.toBe(both.version);
  const reordered = [other, ...running];
  const page = computerSessionIndex(reordered, 1, 1);
  expect(page.items.map((item) => item.id)).toEqual([session.id]);
  expect(page.total).toBe(2);
  page.items.length = 0;
  expect(computerSessionIndex(reordered, 1, 1).items).toHaveLength(1);

  useHub.getState().removeSession(session.id);
  expect(computerSessionIndex(useHub.getState().sessions)).toMatchObject({ total: 0, items: [] });
  expect(computerSessionIndex(original)).toEqual(first);
});

test("accepted remote send clears only submitted content, preserving later edits and files", async () => {
  updateComputerDraft("B", "same", { text: "original", mentionIds: ["source:one"] });
  let accept!: (value: object) => void;
  mock.request.mockImplementation(async (_id, method) => {
    if (method === "send_message")
      return new Promise((resolve) => {
        accept = resolve;
      });
    if (method === "snapshot") throw Error("refresh offline");
    return {};
  });
  const operation = sendComputerMessage("B", "same");
  await vi.waitFor(() => expect(accept).toBeTypeOf("function"));
  updateComputerDraft("B", "same", { text: "later draft", mentionIds: ["source:two"] });
  updateComputerDraft("C", "same", { text: "C draft" });
  setComputerScope("sessions", "C");
  accept({ ok: true });
  await operation;
  expect(computerDraft("B", "same")).toMatchObject({
    text: "later draft",
    mentionIds: ["source:two"],
    pending: undefined,
  });
  expect(computerDraft("C", "same").text).toBe("C draft");
});

test("lost acknowledgement reconciles or retries the identical message payload and ID", async () => {
  updateComputerDraft("B", "lost", { text: "send once" });
  mock.request.mockImplementation(async (_id, method) => {
    if (method === "send_message") throw Error("lost acknowledgement");
    if (method === "message_receipt") return { accepted: false };
    return snapshot();
  });
  await expect(sendComputerMessage("B", "lost")).rejects.toThrow("lost acknowledgement");
  const original = mock.request.mock.calls.find(([, method]) => method === "send_message")![2];
  updateComputerDraft("B", "lost", { text: "new edit" });
  mock.request.mockImplementation(async (_id, method) =>
    method === "message_receipt"
      ? { accepted: false }
      : method === "snapshot"
        ? snapshot()
        : { ok: true },
  );
  await retryComputerMessage("B", "lost");
  const attempts = mock.request.mock.calls.filter(([, method]) => method === "send_message");
  expect(attempts[1][2]).toEqual(original);
  expect(computerDraft("B", "lost").text).toBe("new edit");
  updateComputerDraft("B", "received", {
    text: "old",
    pending: { id: "accepted", text: "old", mentionIds: [], attachmentIds: [] },
  });
  mock.request.mockImplementation(async (_id, method) =>
    method === "message_receipt" ? { accepted: true } : snapshot(),
  );
  expect(await reconcileComputerMessage("B", "received")).toBe(true);
  expect(computerDraft("B", "received").pending).toBeUndefined();
});

test("scheduled action uses displayed source revision and explicit desired enable value after refresh", async () => {
  const source = {
    id: "same",
    name: "source B",
    prompt: "full source prompt",
    agentId: "codex",
    profileId: "",
    workspaceId: "",
    permissionMode: "ask",
    frequency: "daily",
    time: "09:00",
    intervalMinutes: 60,
    enabled: false,
    nextRun: 1,
    busy: false,
    runs: [],
    revision: "old",
    viewRevision: "old-view",
  };
  mock.request.mockImplementation(async (_id, method) =>
    method === "schedule_get" ? source : source,
  );
  const original = (await readComputerSchedule(computerObjectId("B", "same")))!;
  mock.request.mockResolvedValue({ ...source, revision: "new", enabled: true });
  await readComputerSchedule(original.id);
  await setComputerScheduledTaskEnabled(original.id, true, original as ScheduledTask);
  expect(mock.request).toHaveBeenLastCalledWith(
    "B",
    "schedule_action",
    expect.objectContaining({ id: "same", revision: "old", enabled: true }),
  );
});

test("schedule refresh updates the completed run without discarding loaded history", async () => {
  const run = { id: "latest", sessionId: "chat", started: 100, resultAvailable: false };
  const older = { ...run, id: "older", started: 50, status: "cancelled" };
  const plan = {
    id: "latest-run",
    prompt: "full instructions",
    revision: "stored",
    viewRevision: "history",
  };
  let busy = true;
  mock.request.mockImplementation(async (_device, method) => {
    if (method === "schedule_get")
      return { ...plan, busy: true, runs: [{ ...run, status: "thinking" }, older] };
    if (method === "schedule_list")
      return {
        total: 1,
        items: [
          {
            ...plan,
            prompt: "preview",
            busy,
            runs: [{ ...run, status: busy ? "thinking" : "completed", resultAvailable: !busy }],
          },
        ],
      };
    throw Error(`unexpected request: ${method}`);
  });
  const id = computerObjectId("B", plan.id);
  await readComputerSchedule(id);
  expect(isComputerScheduledTaskBusy(id)).toBe(true);
  const pending = refreshComputerSchedules("B");
  busy = false;
  await refreshComputerSchedules("B");
  await pending;
  const [next] = useComputerSchedules.getState().pages.B.items;
  expect(isComputerScheduledTaskBusy(id)).toBe(false);
  expect(next.prompt).toBe(plan.prompt);
  expect(next.runs.map((run) => run.status)).toEqual(["completed", "cancelled"]);
});

test("starting a remote plan needs its revision without paging through its execution history", async () => {
  const plan = {
    id: "plan",
    name: "远程定时计划",
    runsTotal: 1297,
    revision: "plan-revision",
    runs: [],
  };
  mock.request.mockImplementation(async (_device, method) => {
    if (method === "schedule_get" || method === "schedule_action") return plan;
    throw Error(`unexpected request: ${method}`);
  });
  await runComputerScheduledTask(computerObjectId("B", "plan"));
  expect(mock.request.mock.calls).toEqual([
    ["B", "schedule_get", { id: "plan" }],
    ["B", "schedule_action", { id: "plan", revision: "plan-revision", action: "run" }],
  ]);
});

test.each([
  { host: "current host", legacy: false },
  { host: "older host", legacy: true },
])("$host clears reviewed run IDs and reloads history", async ({ legacy }) => {
  const runs = Array.from({ length: 55 }, (_, i) => ({
    id: `record-${i}`,
    sessionId: `chat-${i}`,
    started: 100 - i,
    status: "completed",
    clearable: true,
    resultAvailable: false,
  }));
  const base = {
    id: "plan",
    name: "远程定时计划",
    runsTotal: runs.length,
    revision: "plan-revision",
    viewRevision: "initial-history",
    runs: runs.slice(0, 50),
  };
  let remaining = runs;
  let revision = base.revision;
  let viewRevision = base.viewRevision;
  const detail = () => ({
    ...base,
    revision,
    viewRevision,
    runsTotal: remaining.length,
    runs: remaining.slice(0, 50),
  });
  mock.request.mockImplementation(async (_device, method, args) => {
    if (method === "schedule_get") return detail();
    if (method === "schedule_runs")
      return {
        items: remaining.slice(args.offset),
        total: remaining.length,
        viewRevision,
      };
    if (method === "schedule_action") {
      if (legacy && args.revision !== revision) throw Error("计划已更新，请重新打开后操作");
      remaining = remaining.filter((run) => !args.runIds.includes(run.id));
      viewRevision = "updated-history";
      return { ...detail(), clearedRuns: 2 };
    }
    throw Error(method);
  });
  const task = (await readComputerSchedule(computerObjectId("B", "plan")))!;
  await expect(
    clearComputerScheduledRuns(task, { runIds: [computerObjectId("C", "record-53")] }),
  ).rejects.toThrow("另一台电脑");
  expect(mock.request.mock.calls.filter(([, method]) => method === "schedule_action")).toEqual([]);
  remaining = [{ ...runs[0], id: "new-record", sessionId: "new-chat" }, ...remaining];
  revision = "revision-after-new-run";
  viewRevision = "history-after-new-run";
  await expect(
    clearComputerScheduledRuns(task, { runIds: [task.runs[2].id, task.runs[53].id] }),
  ).resolves.toEqual({ removed: 2, historyComplete: true });
  expect(mock.request).toHaveBeenCalledWith("B", "schedule_action", {
    id: "plan",
    revision: "plan-revision",
    action: "clear-selected",
    runIds: ["record-2", "record-53"],
  });
  const sentRevisions = mock.request.mock.calls
    .filter(([, method]) => method === "schedule_action")
    .map(([, , args]) => args.revision);
  expect(sentRevisions).toEqual(legacy ? ["plan-revision", revision] : ["plan-revision"]);
  const refreshed = useComputerSchedules.getState().pages.B.items[0];
  expect(refreshed.runs).toHaveLength(54);
  expect(refreshed.runs[0].id).toBe(computerObjectId("B", "new-record"));
  expect(refreshed.runs.at(-1)?.id).toBe(computerObjectId("B", "record-54"));
});

test("local cleanup preserves new and replacement records after the reviewed history changes", async () => {
  const record = (id: string) => ({
    id,
    sessionId: id,
    started: 1,
    status: "completed" as const,
  });
  const reviewed = {
    id: "plan",
    runs: [record("boundary"), record("reviewed"), record("gone"), record("busy")],
  } as ScheduledTask;
  const current = {
    ...reviewed,
    runs: [
      record("new"),
      record("boundary"),
      record("reviewed"),
      record("replacement"),
      record("busy"),
    ],
  };
  useHub.setState({
    schedules: [current],
    sessions: [{ id: "busy", status: "thinking", messages: [] } as Session],
  });

  await expect(
    clearComputerScheduledRuns(reviewed, { runIds: reviewed.runs.slice(1).map((run) => run.id) }),
  ).resolves.toEqual({ removed: 1, historyComplete: true });
  expect(useHub.getState().schedules?.[0].runs.map((run) => run.id)).toEqual([
    "new",
    "boundary",
    "replacement",
    "busy",
  ]);
  expect(useHub.getState().save).toHaveBeenCalledOnce();
});

test("aggregate board movement never sends another host's reorder ID, and removal erases source caches", async () => {
  const source = {
    id: "task",
    state: "pending",
    stage: "ready",
    revision: 3,
    runId: "run",
    source: { kind: "manual" },
    title: "task",
    instruction: "do it",
    note: "",
    agentId: "codex",
    workspaceId: "",
    profileId: "",
    parameters: {},
    permissionMode: "ask",
  } as any;
  const item = mapComputerTask("B", source);
  mock.request.mockImplementation(async (_id, method) =>
    method === "task_inbox_list"
      ? { items: [source], total: 1, counts: { pending: 1, started: 0, dismissed: 0 } }
      : source,
  );
  await routedTaskInbox.move(item, "ready", computerObjectId("C", "other"));
  expect(
    mock.request.mock.calls.find(([, method]) => method === "task_inbox_action")?.[2].request,
  ).toMatchObject({ id: "task", revision: 3, runId: "run", beforeId: undefined });
  expect(useComputerTasks.getState().pages.B.page.items).toHaveLength(1);
  useComputerWorkspace.setState({ computers: [] });
  expect(useComputerTasks.getState().pages).toEqual({});
  expect(useComputerSchedules.getState().pages).toEqual({});
  await expect(computerRequest("B", "send_message")).rejects.toThrow("已失效");
});

test("task session links stay on the owning computer and translate the selected conversation identity", async () => {
  const source = { id: "task", revision: 2, state: "pending", source: { kind: "manual" } } as any;
  const item = mapComputerTask("B", source);
  mock.request.mockImplementation(async (_id, method) =>
    method === "task_inbox_list"
      ? { items: [source], total: 1, counts: { pending: 1, started: 0, dismissed: 0 } }
      : source,
  );
  await routedTaskInbox.action(item, {
    action: "link-session",
    note: computerObjectId("B", "existing"),
  });
  expect(
    mock.request.mock.calls.find(([, method]) => method === "task_inbox_action")?.[2].request,
  ).toMatchObject({ id: "task", revision: 2, action: "link-session", note: "existing" });
  mock.request.mockClear();
  await expect(
    routedTaskInbox.action(item, {
      action: "link-session",
      note: computerObjectId("C", "existing"),
    }),
  ).rejects.toThrow("所在电脑");
  await expect(
    routedTaskInbox.action(item, { action: "link-session", note: "local-session" }),
  ).rejects.toThrow("所在电脑");
  await expect(
    routedTaskInbox.action(
      { ...source, id: "local-task" },
      { action: "link-session", note: computerObjectId("B", "existing") },
    ),
  ).rejects.toThrow("所在电脑");
  expect(mock.request).not.toHaveBeenCalled();
});

test("a paired computer confirms a positioned acceptance without rereading its board", async () => {
  mock.snapshots.set("B", {
    status: "connected",
    snapshot: snapshot({ capabilities: ["desktop_workspace_v1", "task_board_placement_v1"] }),
  });
  const prior = {
    id: "delivery",
    revision: 3,
    state: "started",
    stage: "review",
    runId: "run",
    source: { kind: "manual" },
  } as const;
  const done = { ...prior, revision: 4, stage: "done", order: 100 };
  mock.request.mockImplementationOnce(async () => ({
    items: [prior],
    total: 1,
    counts: { pending: 0, started: 1, dismissed: 0 },
  }));
  const {
    items: [task],
  } = await refreshComputerTasks("B");
  mock.request.mockReset().mockResolvedValueOnce(done);
  await routedTaskInbox.move(task, "done", computerObjectId("B", "anchor"));
  expect(mock.request).toHaveBeenCalledTimes(1);
  expect(mock.request.mock.calls[0][2].request).toMatchObject({
    action: "accept",
    place: true,
    beforeId: "anchor",
    runId: "run",
  });
  expect(useComputerTasks.getState().pages.B.page.items[0]).toMatchObject({
    revision: 4,
    stage: "done",
    order: 100,
  });
});

test("remote task editing retains source references and attachment paths when routing the draft", async () => {
  const source = {
    id: "task-with-inputs",
    revision: 3,
    state: "pending",
    stage: "ready",
    title: "带资源任务",
    instruction: "完成任务",
    note: "补充说明",
    agentId: "codex",
    workspaceId: "source-project",
    workspaceIds: ["source-project", "second-project"],
    workspaceMode: "worktree",
    profileId: "",
    permissionMode: "ask",
    parameters: {},
    source: { kind: "manual" },
    mentionIds: ["resource:source-skill"],
    attachments: [
      {
        id: "picture",
        path: "/source/attachments/picture.png",
        name: "picture.png",
        mime: "image/png",
        size: 100,
      },
    ],
  } as any;
  const item = mapComputerTask("B", source);
  expect(item.workspaceIds).toEqual([
    computerObjectId("B", "source-project"),
    computerObjectId("B", "second-project"),
  ]);
  mock.request.mockImplementation(async (_id, method) =>
    method === "task_inbox_list"
      ? { items: [source], total: 1, counts: { pending: 1, started: 0, dismissed: 0 } }
      : source,
  );
  await routedTaskInbox.update(item, "edit", computerTaskDraft("B", item));
  expect(
    mock.request.mock.calls.find(([, method]) => method === "task_inbox_update")?.[2].draft,
  ).toMatchObject({
    workspaceId: "source-project",
    agentId: "codex",
    mentionIds: source.mentionIds,
    attachments: source.attachments,
    workspaceIds: source.workspaceIds,
    workspaceMode: "worktree",
  });
  expect(mock.call).not.toHaveBeenCalledWith("import_attachment", expect.anything());
});

test("attention includes unlinked remote conversations once and preserves the single-computer task view", () => {
  const sessions = [
    { ...summary("needs-answer"), status: "approval", busy: true },
    { ...summary("linked"), status: "approval", busy: true },
  ];
  useComputerWorkspace.setState({
    indexes: {
      B: { items: sessions, complete: true, loading: false, version: "one", updated: 1, error: "" },
    },
  } as any);
  useComputerTasks.setState({
    pages: {
      B: {
        page: {
          items: [
            {
              id: computerObjectId("B", "native-task"),
              sessionId: computerObjectId("B", "linked"),
              state: "started",
              source: { kind: "manual" },
            } as any,
          ],
          total: 1,
          counts: { pending: 0, started: 1, dismissed: 0 },
        },
        loading: false,
        updated: 1,
        error: "",
      },
    },
  });
  const page = computerTaskPageSnapshot("B");
  expect(page.items).toHaveLength(2);
  expect(page.items.filter(isComputerSessionExecution)).toHaveLength(1);
  expect(page.items.find(isComputerSessionExecution)?.sessionId).toBe(
    computerObjectId("B", "needs-answer"),
  );
  expect(computerTaskPageSnapshot("local").items).toHaveLength(0);
});

test("a delayed read cannot restore a removed membership, even after the same computer is authorized again", async () => {
  const { refreshComputerConversation } = await import("../src/lib/computer-conversation");
  let finish!: (value: Snapshot) => void;
  mock.request.mockImplementation(
    () =>
      new Promise<Snapshot>((resolve) => {
        finish = resolve;
      }),
  );
  updateComputerDraft("B", "same", { text: "controller-authored draft" });
  const read = refreshComputerConversation("B", "same");
  useComputerWorkspace.setState({ computers: [device("C")] });
  useComputerWorkspace.setState({ computers: [device("B"), device("C")] });
  finish(
    snapshot({
      sessions: [
        {
          ...summary("same"),
          messages: [],
          queuedMessages: [{ id: "private", text: "revoked source content", revision: 1 }],
        },
      ],
    }),
  );
  await expect(read).rejects.toThrow("本次返回未应用");
  expect(mock.snapshots.get("B").snapshot.sessions).toEqual([]);
  expect(computerDraft("B", "same").text).toBe("controller-authored draft");
});

test("task automation role and dependency IDs stay bound to the source computer", async () => {
  const source = {
    id: "automated",
    revision: 2,
    state: "pending",
    stage: "ready",
    title: "auto",
    instruction: "do it",
    note: "",
    agentId: "codex",
    workspaceId: "",
    profileId: "",
    permissionMode: "ask",
    parameters: {},
    source: { kind: "manual" },
    automation: {
      enabled: false,
      roleMode: "specified",
      roleId: "writer",
      dependencies: ["parent"],
      columnId: "business",
      rules: "source rules",
      maxAttempts: 3,
    },
  } as any;
  const item = mapComputerTask("B", source);
  expect(item.automation).toMatchObject({
    roleId: computerObjectId("B", "writer"),
    dependencies: [computerObjectId("B", "parent")],
  });
  mock.request.mockImplementation(async (_id, method) =>
    method === "task_inbox_list"
      ? { items: [source], total: 1, counts: { pending: 1, started: 0, dismissed: 0 } }
      : source,
  );
  await routedTaskInbox.update(item, "policy", computerTaskDraft("B", item));
  expect(
    mock.request.mock.calls.find(([, method]) => method === "task_inbox_update")?.[2].draft
      .automation,
  ).toEqual(source.automation);
  const foreign = computerTaskDraft("B", item);
  foreign.automation!.dependencies = [computerObjectId("C", "parent")];
  await expect(routedTaskInbox.update(item, "policy", foreign)).rejects.toThrow("另一台电脑");
});
