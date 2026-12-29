import * as fs from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  localRequest,
  PiRoamBridge,
  RoamNative,
  RoamTurn,
  windowsChannel,
} from "../src-tauri/src/desktop_agents/scripts/pi-roam-bridge.mjs";
import { AGENTS } from "../src/lib/hub-defaults";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
const view = (entries: any[] = [], live: any = {}) => ({ entries, docs: { "pi.live": live } });
const assistant = (id: number, text: string) => ({
  id,
  kind: "pi.assistant",
  model: [{ role: "assistant", timestamp: id, content: [{ type: "text", text }] }],
});

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "lumo-roam-test-")));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  let notify = (_view: any) => {};
  const native = {
    version: "1.10.0",
    open: vi.fn(),
    close: vi.fn(),
    models: async () => ({
      models: [
        {
          id: "provider/flash",
          name: "DeepSeek · Flash",
          choice: { provider: "provider", model: "flash", thinking: "off" },
        },
      ],
      choice: { provider: "provider", model: "flash", thinking: "high" },
    }),
    create: vi.fn(async () => ({ workspace: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })),
    attach: vi.fn(async () => view()),
    configure: vi.fn(),
    mcp: vi.fn(async (servers: any[]) => ({ servers, close: vi.fn() })),
    addMcp: vi.fn(async () => "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
    removeMcp: vi.fn(),
    view: vi.fn(async () => view([assistant(1, "earlier answer")])),
    observe: vi.fn((callback: typeof notify, signal: AbortSignal) => {
      notify = callback;
      callback(view([assistant(1, "earlier answer")]));
      return new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
    }),
    submit: vi.fn(async () => {
      notify(
        view([assistant(1, "earlier answer"), { id: 2, kind: "pi.harness.input" }], { run: {} }),
      );
    }),
    abort: vi.fn(async () => {}),
  };
  const output: any[] = [];
  const bridge = new PiRoamBridge({
    native,
    stateRoot: root + "/state",
    output: (p: any) => output.push(p),
  });
  await bridge.initialize();
  const session = await bridge.session({ cwd: root, mcpServers: [] }, false);
  const params = { sessionId: session.sessionId };
  return { root, native, bridge, output, params, notify: (v: any) => notify(v) };
}

it("keeps official Roam separate from the independent ACP adapter", () => {
  expect(AGENTS.find((a) => a.id === "pi-roam")).toMatchObject({
    name: "Pi Roam",
    command: "pi-roam",
    args: [],
  });
  expect(AGENTS.find((a) => a.id === "pi")).toMatchObject({ name: "Pi (ACP)", command: "pi-acp" });
});

it.skipIf(process.platform === "win32")(
  "decodes Unicode split across native socket reads",
  async () => {
    // macOS limits Unix socket paths to 103 bytes.
    const root = await fs.mkdtemp("/tmp/roam-socket-");
    const socketPath = path.join(root, "test.sock");
    const server = createServer((socket) => {
      socket.once("data", () => {
        const response = Buffer.from('{"name":"会话"}\n');
        socket.write(response.subarray(0, 10));
        setTimeout(() => socket.end(response.subarray(10)), 30);
      });
    });
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(root, { recursive: true, force: true });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(socketPath, resolve);
    });
    await expect(localRequest(socketPath, { kind: "status" })).resolves.toEqual({ name: "会话" });
  },
);

it("reads native models/defaults and creates no native session while probing", async () => {
  const f = await fixture();
  expect(f.bridge.options()[0]).toMatchObject({
    currentValue: "provider/flash",
    options: [{ value: "provider/flash", name: "DeepSeek · Flash" }],
  });
  expect(f.bridge.thinking).toBe("high");
  expect(f.native.create).not.toHaveBeenCalled();
  await expect(fs.stat(f.root + "/state")).rejects.toThrow();
});

it("uses Roam's authenticated Windows client for status and login and rejects unproven replies", async () => {
  const root = path.join(tmpdir(), "Pi 测试");
  const status = { kind: "running", version: "1.12.0" };
  const link = { kind: "answer", value: "fixture" };
  const askServer = vi
    .fn()
    .mockResolvedValueOnce({ kind: "answered", answer: status })
    .mockResolvedValueOnce({ kind: "answered", answer: link })
    .mockResolvedValueOnce({ kind: "unproven", answer: link });
  const request = windowsChannel(path.join(root, "server.sock"), { askServer });
  const login = { kind: "command", name: "owner-link" };
  await expect(request({ kind: "status" })).resolves.toEqual(status);
  await expect(request(login)).resolves.toEqual(link);
  await expect(request(login)).rejects.toThrow();
  expect(askServer.mock.calls).toEqual([
    [root, { kind: "status" }, 5000],
    [root, login, 5000],
    [root, login, 5000],
  ]);
});

it("installs session-owned MCP and removes its endpoints when closing", async () => {
  const f = await fixture();
  const servers = [{ name: "external", url: "http://127.0.0.1/mcp" }];
  await f.bridge.session({ cwd: f.root, mcpServers: servers }, false);
  expect(f.native.mcp).toHaveBeenCalledWith(servers, f.root, expect.any(Function));
  await f.bridge.attach();
  expect(f.native.addMcp).toHaveBeenCalledWith("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", servers[0]);
  const file = f.bridge.file;
  expect(JSON.parse(await fs.readFile(file, "utf8")).mcpThings).toHaveLength(1);
  await f.bridge.close();
  expect(f.native.removeMcp).toHaveBeenLastCalledWith("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", [
    "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  ]);
  expect(JSON.parse(await fs.readFile(file, "utf8")).mcpThings).toEqual([]);
});

it("leaves the current session intact when an injected server fails", async () => {
  const f = await fixture();
  f.native.mcp.mockRejectedValueOnce(
    Object.assign(new Error("Cannot connect"), { mcpServer: "external" }),
  );
  await f.bridge.dispatch({
    id: 4,
    method: "session/new",
    params: { cwd: f.root, mcpServers: [{ name: "external" }] },
  });
  expect(f.output.at(-1)?.error).toMatchObject({ code: -32001, data: { mcpServer: "external" } });
  expect(f.bridge.sessionId).toBe(f.params.sessionId);
  expect(f.native.create).not.toHaveBeenCalled();
});

it("requires ACP permission for injected tools and cancels pending permission on stop", async () => {
  const f = await fixture();
  const prompt = f.bridge.prompt({ ...f.params, prompt: [{ type: "text", text: "Hi" }] });
  await vi.waitFor(() => expect(f.native.submit).toHaveBeenCalled());
  const tool = { name: "read_nonce" };
  const allowed = f.bridge.authorize("external", tool, {}, new AbortController().signal);
  const approval = f.output.at(-1);
  expect(approval.method).toBe("session/request_permission");
  await f.bridge.dispatch({
    id: approval.id,
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  });
  await expect(allowed).resolves.toBeUndefined();
  const denied = f.bridge.authorize("external", tool, {}, new AbortController().signal);
  const rejected = expect(denied).rejects.toThrow("取消");
  await f.bridge.cancel(f.params);
  await rejected;
  await expect(prompt).resolves.toEqual({ stopReason: "cancelled" });
  expect(f.bridge.permissions.size).toBe(0);
});

it("streams only new output and resumes the same owned native workspace after restart", async () => {
  const f = await fixture();
  const prompt = f.bridge.prompt({ ...f.params, prompt: [{ type: "text", text: "Hi" }] });
  await vi.waitFor(() => expect(f.native.submit).toHaveBeenCalled());
  f.notify(view([assistant(1, "earlier answer"), assistant(3, "你好")], { run: {} }));
  f.notify(view([assistant(3, "你好 Pi")], {}));
  await expect(prompt).resolves.toEqual({ stopReason: "end_turn" });
  expect(f.output.map((p) => p.params.update.content.text).join("")).toBe("你好 Pi");
  const restored = new PiRoamBridge({
    native: f.native,
    stateRoot: f.root + "/state",
    output: () => {},
  });
  await restored.initialize();
  await restored.session({ ...f.params, cwd: f.root }, true);
  await restored.attach();
  expect(f.native.create).toHaveBeenCalledTimes(1);
  expect(f.native.attach).toHaveBeenLastCalledWith("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  const otherWorkspace = path.join(f.root, "another-workspace");
  await fs.mkdir(otherWorkspace);
  await expect(restored.session({ ...f.params, cwd: otherWorkspace }, true)).rejects.toThrow(
    "工作目录",
  );
  await expect(
    restored.session({ sessionId: "pi-roam:../../stolen", cwd: f.root }, true),
  ).rejects.toThrow("Lumo 创建");
});

it("waits for an idle native view after Stop acknowledges cancellation", async () => {
  const native = new RoamNative({ packageRoot: "/fixture", socketPath: "/fixture/socket" }) as any;
  let release!: () => void;
  native.stop = { abort: vi.fn(async () => {}) };
  native.read = { view: {} };
  native.deadline = vi.fn(() => "bounded context");
  native.v = {
    until: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    ),
  };
  let settled = false;
  const stopping = native.abort().then(() => {
    settled = true;
  });
  await vi.waitFor(() => expect(native.v.until).toHaveBeenCalled());
  expect(settled).toBe(false);
  const [source, idle, context] = native.v.until.mock.calls[0];
  expect(source).toBe(native.read.view);
  expect(context).toBe("bounded context");
  expect(idle(view([], { run: {} }))).toBe(false);
  expect(idle(null)).toBe(false);
  expect(idle(view())).toBe(true);
  release();
  await stopping;
  expect(settled).toBe(true);
});

it("waits for native cancellation before reporting cancelled and releases the observer", async () => {
  const f = await fixture();
  const prompt = f.bridge.prompt({ ...f.params, prompt: [{ type: "text", text: "Long task" }] });
  await vi.waitFor(() => expect(f.native.submit).toHaveBeenCalled());
  let stopped!: () => void;
  f.native.abort.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        stopped = resolve;
      }),
  );
  const cancel = f.bridge.cancel(f.params);
  let settled = false;
  void prompt.then(() => {
    settled = true;
  });
  f.notify(view([assistant(3, "current output")]));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  stopped();
  await cancel;
  await expect(prompt).resolves.toEqual({ stopReason: "cancelled" });
  expect(f.native.observe.mock.calls[0][1].aborted).toBe(true);
});

it("stops once after an in-flight native submission is acknowledged", async () => {
  const f = await fixture();
  let acknowledge!: () => void;
  f.native.submit.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve;
      }),
  );
  const prompt = f.bridge.prompt({ ...f.params, prompt: [{ type: "text", text: "Hi" }] });
  await vi.waitFor(() => expect(f.native.submit).toHaveBeenCalled());
  const cancelling = Promise.all([f.bridge.cancel(f.params), f.bridge.cancel(f.params)]);
  const stopsBeforeAcknowledgment = f.native.abort.mock.calls.length;
  acknowledge();
  await cancelling;
  await expect(prompt).resolves.toEqual({ stopReason: "cancelled" });
  expect(stopsBeforeAcknowledgment).toBe(0);
  expect(f.native.abort).toHaveBeenCalledTimes(1);
});

it("releases its observer when sending fails and allows a later turn", async () => {
  const f = await fixture();
  f.native.submit.mockRejectedValueOnce(new Error("native send failed"));
  await expect(
    f.bridge.prompt({ ...f.params, prompt: [{ type: "text", text: "Hi" }] }),
  ).rejects.toThrow("native send failed");
  expect(f.native.observe.mock.calls[0][1].aborted).toBe(true);
  expect(f.bridge.active).toBeUndefined();
});

it("handles native failures and deduplicates partial messages at commit", () => {
  const output: any[] = [];
  const turn = new RoamTurn(view([assistant(1, "old")]), (p: any) => output.push(p));
  const message = assistant(5, "Hello").model[0];
  expect(turn.accept(view([], { run: {}, generation: { message } }))).toBe(false);
  expect(turn.accept(view([assistant(5, "Hello world")], {}))).toBe(true);
  expect(output.map((p) => p.content.text).join("")).toBe("Hello world");
  const failed = new RoamTurn(view(), () => {});
  failed.accept(view([], { run: {} }));
  expect(() => failed.accept(view([], { runFailure: { detail: "Quota exceeded" } }))).toThrow(
    "Quota exceeded",
  );
});
