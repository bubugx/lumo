import { beforeEach, describe, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({
  state: {} as any,
  pending: [] as any[],
  claimed: new Set<string>(),
  receipts: new Map<string, any>(),
  call: vi.fn(),
  listen: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));
vi.mock("../src/lib/store", () => ({
  useHub: { getState: () => fixture.state, subscribe: fixture.subscribe },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: fixture.listen }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: fixture.call,
  errorText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
import {
  channelTaskResult,
  parseChannelCommand,
  pollChannelTasks,
  watchChannelTasks,
  type ChannelIncoming,
} from "../src/lib/channel-tasks";
const incoming = (patch: Partial<ChannelIncoming> = {}): ChannelIncoming => ({
  id: "inbox-1",
  channelId: "channel",
  conversation: "chat",
  sender: "owner",
  text: "请生成报告",
  at: Date.now(),
  agentId: "agent",
  workspaceId: "workspace",
  permissionMode: "ask",
  controlSince: "1000",
  ...patch,
});
async function tick(item?: ChannelIncoming) {
  fixture.pending = item ? [item] : [];
  await pollChannelTasks();
  await Promise.resolve();
}
const replies = () =>
  fixture.call.mock.calls.filter(([c]) => c === "notification_control_reply").map(([, a]) => a);
beforeEach(() => {
  fixture.pending = [];
  fixture.claimed.clear();
  fixture.receipts.clear();
  fixture.call.mockReset().mockImplementation(async (command: string, args: any) => {
    if (command === "notification_control_pending") return fixture.pending;
    if (command === "notification_control_propose") {
      fixture.claimed.add(args.id);
      return { id: "proposal-1" };
    }
    if (command === "notification_control_claim") {
      if (fixture.claimed.has(args.id)) return false;
      fixture.claimed.add(args.id);
      return true;
    }
    if (command === "notification_control_reply") {
      const key = args.id + args.phase;
      const receipt = fixture.receipts.get(key) || {
        channelId: "channel",
        name: "chat",
        status: "sent",
        at: Date.now(),
      };
      fixture.receipts.set(key, receipt);
      return receipt;
    }
    throw new Error(command);
  });
  fixture.state = {
    sessions: [],
    workspaces: [{ id: "workspace" }],
    detections: [{ id: "agent", installed: true }],
    update: (patch: object) => Object.assign(fixture.state, patch),
    notify: vi.fn(),
    save: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    controlExecution: vi.fn(async () => {}),
    newSession: vi.fn(() => {
      const s = {
        id: "session-" + (fixture.state.sessions.length + 1),
        workspaceId: "workspace",
        agentId: "agent",
        messages: [],
        status: "idle",
        mode: "single",
      };
      fixture.state.sessions.push(s);
      return s;
    }),
    send: vi.fn(async (text: string, _files: any, options: any) => {
      expect(fixture.state.save).toHaveBeenCalled();
      expect(fixture.claimed.size).toBeGreaterThan(0);
      fixture.state.sessions = fixture.state.sessions.map((s: any) =>
        s.id === options.sessionId
          ? {
              ...s,
              status: "completed",
              messages: [
                ...s.messages,
                {
                  id: "user" + s.messages.length,
                  role: "user",
                  blocks: [{ type: "text", text }],
                  time: 1,
                },
                {
                  id: "reply" + s.messages.length,
                  role: "assistant",
                  blocks: [{ type: "text", text: "执行结果：" + text }],
                  status: "completed",
                  finishedAt: 2,
                  time: 1,
                },
              ],
            }
          : s,
      );
    }),
  };
});
describe("client chat task runtime", () => {
  it("checks the durable inbox twice per idle minute and wakes for pushed or overlapping arrivals", async () => {
    vi.useFakeTimers();
    const off = vi.fn();
    fixture.listen.mockResolvedValue(off);
    const stop = watchChannelTasks();
    let stopped = false;
    try {
      const pendingCalls = () =>
        fixture.call.mock.calls.filter(([command]) => command === "notification_control_pending");
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingCalls()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(60000);
      expect(pendingCalls()).toHaveLength(3);

      let completeRead!: (items: ChannelIncoming[]) => void;
      fixture.call.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            completeRead = resolve;
          }),
      );
      const receive = fixture.listen.mock.calls[0][1];
      receive();
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingCalls()).toHaveLength(4);
      receive();
      receive();
      completeRead([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(pendingCalls()).toHaveLength(5);
      stop();
      stopped = true;
      await vi.advanceTimersByTimeAsync(60000);
      expect(pendingCalls()).toHaveLength(5);
      expect(off).toHaveBeenCalledOnce();
    } finally {
      if (!stopped) stop();
      vi.useRealTimers();
    }
  });
  it("parses commands while preserving goal instructions and multiline task contents", () => {
    expect(parseChannelCommand("/task 内容\n第二行")).toEqual({
      command: "task",
      args: "内容\n第二行",
    });
    expect(parseChannelCommand("/goal 完成修复")).toEqual({
      command: "task",
      args: "/goal 完成修复",
    });
    expect(parseChannelCommand("/result task-id")).toEqual({
      command: "result",
      args: "task-id",
    });
    expect(parseChannelCommand("/propose\n先检查\n再提出修复任务")).toEqual({
      command: "propose",
      args: "先检查\n再提出修复任务",
    });
  });
  it("routes proposals to the durable native inbox and acknowledges without executing", async () => {
    await tick(incoming({ text: "/propose\n先检查\n再提出修复任务" }));
    await tick();
    expect(fixture.call).toHaveBeenCalledWith("notification_control_propose", { id: "inbox-1" });
    expect(fixture.state.newSession).not.toHaveBeenCalled();
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(replies().some((reply) => reply.notice.title.includes("已加入任务收件箱"))).toBe(true);
  });
  it("claims and persists before dispatch, then sends the actual result to the origin", async () => {
    await tick(incoming());
    await tick();
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
    expect(fixture.state.sessions[0]).toMatchObject({
      agentId: "agent",
      workspaceId: "workspace",
      permissionMode: "ask",
      channelTask: {
        inboxId: "inbox-1",
        dispatch: "returned",
        resultReceipt: { status: "sent" },
      },
    });
    expect(replies()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phase: "accepted" }),
        expect.objectContaining({
          phase: "result",
          notice: expect.objectContaining({ text: "执行结果：请生成报告" }),
        }),
      ]),
    );
  });
  it("deduplicates repeated inbound messages without creating another session", async () => {
    await tick(incoming());
    await tick(incoming());
    await tick(incoming());
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
    expect(fixture.state.sessions).toHaveLength(1);
  });
  it("does not execute when the workspace or Agent is missing", async () => {
    fixture.state.workspaces = [];
    await tick(incoming());
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(replies().at(-1).phase).toBe("error");
  });
  it("does not execute after persistence fails", async () => {
    fixture.state.save.mockRejectedValueOnce(new Error("disk full"));
    await tick(incoming());
    expect(fixture.state.send).not.toHaveBeenCalled();
    expect(replies().some((r) => r.phase === "error")).toBe(true);
  });
  it("does not treat a resolved preflight failure as a completed task", async () => {
    fixture.state.send.mockResolvedValue(undefined);
    await tick(incoming());
    await tick();
    expect(replies().at(-1).notice.text).toContain("Agent 未启动");
  });
  it("does not replay a reserved execution after renderer restart", async () => {
    await tick(incoming());
    fixture.state.sessions[0].channelTask.dispatch = "reserved";
    fixture.state.sessions[0].messages = [];
    fixture.state.sessions[0].status = "idle";
    await tick();
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
    expect(replies().at(-1).notice.text).toContain("没有自动重复执行");
  });
  it.each([{ sender: "other" }, { conversation: "other" }, { channelId: "other" }])(
    "keeps commands scoped to sender, conversation and channel (%j)",
    async (patch) => {
      await tick(incoming());
      await tick();
      await tick(incoming({ id: "query", text: "/stop session-1", ...patch }));
      expect(fixture.state.stop).not.toHaveBeenCalled();
      expect(replies().at(-1).notice.text).toContain("只能查询或控制");
    },
  );
  it("pauses recurring execution before stopping the owned task", async () => {
    await tick(incoming());
    await tick();
    fixture.state.sessions[0].execution = { status: "active" };
    await tick(incoming({ id: "stop", text: "/stop session-1" }));
    expect(fixture.state.controlExecution).toHaveBeenCalledWith("session-1", "pause");
    expect(fixture.state.stop).toHaveBeenCalledWith("session-1");
  });
  it("continues the owned session on /reply without creating a new one", async () => {
    await tick(incoming());
    await tick();
    await tick(incoming({ id: "followup", text: "/reply session-1 增加图表" }));
    await tick();
    expect(fixture.state.sessions).toHaveLength(1);
    expect(fixture.state.send).toHaveBeenLastCalledWith("增加图表", [], {
      sessionId: "session-1",
    });
    expect(replies().at(-1).notice.text).toBe("执行结果：增加图表");
  });
  it("rejects /reply when the channel's execution policy changed", async () => {
    await tick(incoming());
    await tick();
    await tick(
      incoming({
        id: "followup",
        text: "/reply session-1 新内容",
        permissionMode: "full",
      }),
    );
    expect(fixture.state.send).toHaveBeenCalledTimes(1);
    expect(replies().at(-1).notice.text).toContain("当前渠道设置不同");
  });
  it("notifies approval once and waits for local approval", async () => {
    fixture.state.send.mockImplementation(async () => {
      fixture.state.sessions[0].status = "approval";
    });
    await tick(incoming());
    await tick();
    await tick();
    expect(replies().filter((r) => r.phase === "approval")).toHaveLength(1);
    expect(replies().filter((r) => r.phase === "result")).toHaveLength(0);
  });
  it("does not let a revoked channel block the remaining inbox", async () => {
    await tick(incoming());
    const normal = fixture.call.getMockImplementation()!;
    fixture.call.mockImplementation(async (c, a) => {
      if (c === "notification_control_reply" && (a as any).phase === "result")
        throw Error("渠道已关闭或发送者授权已撤销");
      return normal(c, a);
    });
    await tick(incoming({ id: "help", text: "/help" }));
    expect(replies().at(-1).phase).toBe("command");
    expect(fixture.state.sessions[0].channelTask.resultReceipt.status).toBe("error");
  });
  it("result text excludes a later manual conversation", async () => {
    await tick(incoming());
    const s = fixture.state.sessions[0];
    s.messages.push(
      { role: "user", blocks: [] },
      {
        role: "assistant",
        blocks: [{ type: "text", text: "private later answer" }],
      },
    );
    expect(channelTaskResult(s)).not.toContain("private later");
  });
});
it("returns the final goal iteration and preserves the delivered result through later local turns", async () => {
  await tick(incoming());
  const s = fixture.state.sessions[0];
  s.messages[1].executionId = "goal";
  s.messages.push({
    id: "next",
    role: "assistant",
    executionId: "goal",
    status: "completed",
    finishedAt: 3,
    blocks: [{ type: "text", text: "目标最终完成" }],
  });
  await tick();
  expect(replies().at(-1).notice.text).toBe("目标最终完成");
  fixture.state.sessions[0].messages = [];
  expect(channelTaskResult(fixture.state.sessions[0])).toBe("目标最终完成");
});
