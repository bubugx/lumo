import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  Frames,
  KimiBridge,
  writeAcp,
} from "../src-tauri/src/desktop_agents/scripts/kimi-bridge.mjs";

// The macOS bridge uses symlinks. Exercise its lifecycle on Windows without
// requiring administrator rights or enabling Developer Mode for the test suite.
vi.mock("node:fs/promises", async (importOriginal) => {
  const native = await importOriginal<typeof import("node:fs/promises")>();
  if (process.platform !== "win32") return native;
  return {
    ...native,
    async symlink(target: string, link: string) {
      const directory = (await native.stat(target)).isDirectory();
      try {
        await native.symlink(target, link, directory ? "dir" : "file");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        if (directory) await native.symlink(target, link, "junction");
        else await native.link(target, link);
      }
    },
  };
});

type Packet = { id?: string | number; method?: string; params?: Record<string, any>; result?: any };
const frame = (packet: Packet) => {
  const data = JSON.stringify(packet);
  return Buffer.from(`Content-Length: ${Buffer.byteLength(data)}\r\n\r\n${data}`);
};
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("decodes split UTF-8 frames and multiple native RPC packets", () => {
  const packets: Packet[] = [];
  const parser = new Frames((packet: Packet) => packets.push(packet));
  const expected = [
    { id: 1, result: { text: "你好 Kimi" } },
    { method: "notice", params: {} },
  ];
  const bytes = Buffer.concat(expected.map(frame));
  for (const byte of bytes) parser.push(Buffer.from([byte]));
  expect(packets).toEqual(expected);
  expect(() =>
    new Frames(() => {}).push(Buffer.from("Content-Length: 999999999\r\n\r\n")),
  ).toThrow();
  expect(() => new Frames(() => {}).push(Buffer.alloc(4097, 65))).toThrow();
});

async function fixture(
  credentials: Record<string, string | string[]> = { apiKey: "fixture-private-key" },
) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "lumo-kimi-test-")));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const resources = root + "/resources",
    configPath = root + "/original.json",
    stateRoot = root + "/state";
  await fs.mkdir(resources + "/daimon-bundle", { recursive: true });
  await fs.writeFile(resources + "/daimon-bundle/bundle.json", '{"version":"1.0.24"}');
  const source = JSON.stringify({
    credentials: { kimiCode: credentials },
    model: { current: "fast", thinkingLevel: "high" },
    agents: { defaults: {} },
  });
  await fs.writeFile(configPath, source);
  const output: Packet[] = [],
    lines: string[] = [],
    requests: Packet[] = [],
    children: any[] = [];
  const stdout = new PassThrough();
  stdout.on("data", (chunk: Buffer) => lines.push(chunk.toString()));
  let turn = 0;
  let onSend = (
    _notify: (method: string, params: Record<string, any>) => void,
    _packet: Packet,
  ) => {};
  const spawnNative = (
    _command: string,
    _args: string[],
    options: { env: Record<string, string> },
  ) => {
    const child = new EventEmitter() as any;
    child.stdio = [
      new PassThrough(),
      new PassThrough(),
      new PassThrough(),
      new PassThrough(),
      new PassThrough(),
    ];
    child.stdout = child.stdio[1];
    child.stderr = child.stdio[2];
    child.kill = () => {
      queueMicrotask(() => child.emit("exit", 0));
      return true;
    };
    const notify = (method: string, params: Record<string, any>) =>
      child.stdio[4].write(frame({ method, params }));
    const parser = new Frames((packet: Packet) => {
      requests.push(packet);
      let result: any = {};
      switch (packet.method) {
        case "models.list":
          result = {
            current: "fast",
            models: [
              { alias: "fast", id: "fast-native", label: "Fast" },
              { alias: "deep", id: "deep-native" },
            ],
          };
          break;
        case "conversations.getKimiModelList":
          result = {
            models: [
              { model: "fast-native", supportEfforts: ["low", "high"], defaultEffort: "high" },
              { model: "deep-native", supportEfforts: ["low", "max"], defaultEffort: "max" },
            ],
          };
          break;
        case "conversations.create":
          result = {
            conversation: {
              conversationKey: `${packet.params!.sessionKey}:conversation:11111111-1111-4111-8111-111111111111`,
            },
          };
          break;
        case "conversations.send":
          result = { accepted: true, turnId: `turn-${++turn}` };
          onSend(notify, packet);
          break;
        case "conversations.cancel":
          notify("conversations.message.cancelled", {
            conversationKey: packet.params!.conversationKey,
            turnId: `turn-${turn}`,
          });
          break;
      }
      child.stdio[4].write(frame({ id: packet.id, result }));
    });
    child.stdio[3].on("data", (chunk: Buffer) => parser.push(chunk));
    children.push({ child, notify, share: options.env.KIMI_SHARE_DIR });
    return child;
  };
  const make = () => {
    const bridge = new KimiBridge({
      resources,
      configPath,
      stateRoot,
      spawnNative,
      output: (packet: Packet) => {
        output.push(packet);
        writeAcp(packet, stdout);
      },
    });
    cleanups.push(() => bridge.close());
    return bridge;
  };
  const bridge = make();
  await bridge.initialize();
  const session = await bridge.session({ cwd: root }, false);
  const emit = (method: string, params: Record<string, any> = {}) =>
    children.at(-1).notify(method, {
      conversationKey: bridge.conversationKey,
      turnId: `turn-${turn}`,
      ...params,
    });
  const complete = (text: string) =>
    emit("conversations.message.complete", {
      message: { id: "assistant", role: "assistant", parts: [{ kind: "text", text }] },
    });
  const prompt = (text = "你好") =>
    bridge.prompt({ sessionId: session.sessionId, prompt: [{ type: "text", text }] });
  return {
    root,
    configPath,
    source,
    stateRoot,
    bridge,
    session,
    output,
    lines,
    requests,
    children,
    make,
    emit,
    complete,
    prompt,
    onSend: (callback: typeof onSend) => {
      onSend = callback;
    },
  };
}

it("uses the native app model catalog, isolates credentials and preserves state across restarts", async () => {
  const f = await fixture();
  expect(f.session.configOptions[0].options.map((item: any) => item.value)).toEqual([
    "fast",
    "deep",
  ]);
  const native = f.children.at(-1)!;
  const temporary = f.bridge.temporary;
  const overlay = JSON.parse(await fs.readFile(temporary + "/config.json", "utf8"));
  expect(overlay.credentials.kimiCode.apiKey).toBe("fixture-private-key");
  expect(overlay.agents.defaults.approvalMode).toBe("manual");
  expect(overlay.agents.entries.main.workDir).toBe(f.root);
  const configLink = native.share + "/kernel-home/config.toml";
  const config = await fs.lstat(configLink);
  if (process.platform === "win32" && !config.isSymbolicLink()) {
    expect(config.nlink).toBe(2);
    expect(config.ino).toBe((await fs.stat(path.join(temporary, "kernel-config.toml"))).ino);
  } else expect(config.isSymbolicLink()).toBe(true);
  await fs.writeFile(configLink, "fixture-private-key");
  await fs.writeFile(native.share + "/kernel-home/history.json", '"native history"');
  f.onSend(() => f.complete("first"));
  await f.prompt();
  await f.bridge.close();
  await expect(fs.stat(temporary)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fs.stat(configLink)).rejects.toMatchObject({ code: "ENOENT" });
  const resumed = f.make();
  await resumed.initialize();
  await resumed.session({ cwd: f.root, sessionId: f.session.sessionId }, true);
  expect(resumed.conversationKey).toBe(f.bridge.conversationKey);
  expect(await fs.readFile(native.share + "/kernel-home/history.json", "utf8")).toBe(
    '"native history"',
  );
  expect(await fs.readFile(f.configPath, "utf8")).toBe(f.source);
});

it("buffers notifications preceding send's reply, filters other turns and emits each text suffix once", async () => {
  const f = await fixture();
  f.onSend(() => {
    f.emit("conversations.message.snapshot", {
      conversationKey: "desktop-other",
      message: { role: "assistant", parts: [{ kind: "text", text: "private other conversation" }] },
    });
    for (const text of ["你", "你好", "你好"])
      f.emit("conversations.message.snapshot", {
        message: { id: "assistant", role: "assistant", parts: [{ kind: "text", text }] },
      });
    f.complete("你好，fixture-private-key");
  });
  expect(await f.prompt()).toEqual({ stopReason: "end_turn" });
  const texts = f.output
    .filter((packet) => packet.params?.update?.sessionUpdate === "agent_message_chunk")
    .map((packet) => packet.params!.update.content.text)
    .join("");
  expect(texts).toBe("你好，<REDACTED>");
  expect(JSON.stringify(f.output)).not.toContain("fixture-private-key");
  expect(JSON.stringify(f.output)).not.toContain("private other conversation");
});

it("masks escaped credentials in ACP text, tools, approvals and errors before writing JSON lines", async () => {
  const apiKey = 'fixture-"quoted"\\path\nline\tprivate';
  const token = `${apiKey}-longer`;
  const password = 'p"\\\t';
  const f = await fixture({ apiKey, token, passwords: [password, "2.0"] });
  const safe = '保留 "quotes"、\\ 和换行\n';
  f.onSend(() => {
    f.emit("conversations.message.snapshot", {
      message: {
        id: "assistant",
        role: "assistant",
        parts: [
          { kind: "text", text: safe + token + "!" },
          { kind: "reasoning", text: `thinking: ${apiKey}!` },
          {
            kind: "tool-call",
            toolCallId: "tool-1",
            toolName: "Shell",
            args: JSON.stringify({ command: `echo ${apiKey}` }),
          },
          {
            kind: "tool-result",
            toolCallId: "tool-1",
            output: {
              logs: [safe, { text: `${apiKey} / ${token}` }, password],
              [apiKey]: { id: "2.0", method: token },
              ok: false,
              code: 7,
              data: null,
            },
            isError: true,
          },
        ],
      },
    });
    f.emit("interaction.pending", {
      interaction: {
        id: "approval",
        kind: "tool-approval",
        turn: { conversationKey: f.bridge.conversationKey },
        payload: { message: `approve ${token}`, args: [apiKey] },
      },
    });
    f.emit("conversations.message.error", { error: { message: safe + token } });
  });
  await f.bridge.dispatch({
    id: 42,
    method: "session/prompt",
    params: { sessionId: f.session.sessionId, prompt: [{ type: "text", text: "test" }] },
  });

  const wire = f.lines.join("");
  expect(wire).not.toContain("fixture-");
  expect(wire).not.toContain("-longer");
  const packets = wire
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(packets).toEqual(f.output);
  expect(packets.every((packet) => packet.jsonrpc === "2.0")).toBe(true);
  expect(
    packets.map((packet) => packet.params?.update || packet.params?.toolCall || packet),
  ).toMatchObject([
    { sessionUpdate: "agent_message_chunk", content: { text: `${safe}<REDACTED>!` } },
    { sessionUpdate: "agent_thought_chunk", content: { text: "thinking: <REDACTED>!" } },
    { sessionUpdate: "tool_call", rawInput: '{"command":"echo <REDACTED>"}' },
    {
      sessionUpdate: "tool_call_update",
      status: "failed",
      rawOutput: {
        logs: [safe, { text: "<REDACTED> / <REDACTED>" }, "<REDACTED>"],
        "<REDACTED>": { id: "<REDACTED>", method: "<REDACTED>" },
        ok: false,
        code: 7,
        data: null,
      },
    },
    { title: "approve <REDACTED>", rawInput: { args: ["<REDACTED>"] } },
    { id: 42, error: { code: -32000, message: `${safe}<REDACTED>` } },
  ]);
});

it("holds possible credential prefixes across native snapshots without dropping safe text", async () => {
  const apiKey = 'fixture-"secret"\\tail';
  const f = await fixture({ apiKey });
  f.onSend(() => {
    for (const suffix of ["fi", "fixture-", apiKey, `${apiKey} final fi`]) {
      f.emit("conversations.message.snapshot", {
        message: {
          id: "assistant",
          role: "assistant",
          parts: [{ kind: "text", text: `safe: ${suffix}` }],
        },
      });
    }
    f.complete(`safe: ${apiKey} final fi`);
  });
  await f.prompt();
  expect(f.output.map((packet) => packet.params!.update.content.text).join("")).toBe(
    "safe: <REDACTED> final fi",
  );
  expect(f.lines.join("")).not.toContain("fixture-");
});

it("maps native tool calls and tool results to the same ACP tool", async () => {
  const f = await fixture();
  f.onSend(() => {
    f.emit("conversations.message.snapshot", {
      message: {
        id: "assistant",
        role: "assistant",
        parts: [
          { kind: "tool-call", toolCallId: "tool-1", toolName: "Shell", args: '{"command":"pwd"}' },
        ],
      },
    });
    f.emit("conversations.message.snapshot", {
      message: {
        id: "assistant",
        role: "assistant",
        parts: [{ kind: "tool-result", toolCallId: "tool-1", output: "workspace", isError: false }],
      },
    });
    f.complete("done");
  });
  await f.prompt();
  const tools = f.output
    .filter((packet) => packet.params?.update?.toolCallId === "tool-1")
    .map((packet) => packet.params!.update);
  expect(tools.map((item) => [item.sessionUpdate, item.status])).toEqual([
    ["tool_call", "in_progress"],
    ["tool_call_update", "completed"],
  ]);
  expect(tools[1].rawOutput).toBe("workspace");
});

it("forwards manual tool permission and never approves a rejected action", async () => {
  const f = await fixture();
  const running = f.prompt();
  await Promise.resolve();
  f.emit("interaction.pending", {
    interaction: {
      id: "native-approval",
      kind: "tool-approval",
      turn: { conversationKey: f.bridge.conversationKey },
      payload: { toolName: "Shell", message: "执行命令" },
    },
  });
  await expect
    .poll(() => f.output.some((packet) => packet.method === "session/request_permission"))
    .toBe(true);
  const permission = f.output.find((packet) => packet.method === "session/request_permission")!;
  expect(permission.params!.toolCall.title).toBe("执行命令");
  await f.bridge.dispatch({
    id: permission.id,
    result: { outcome: { outcome: "selected", optionId: "reject" } },
  });
  await Promise.resolve();
  expect(
    f.requests.find((packet) => packet.method === "interaction.respond")?.params?.response,
  ).toEqual({ decision: "rejected" });
  f.complete("rejected");
  await running;
});

it("cancels the native turn and permits the following prompt", async () => {
  const f = await fixture();
  const running = f.prompt();
  await Promise.resolve();
  await f.bridge.cancel({ sessionId: f.session.sessionId });
  expect(await running).toEqual({ stopReason: "cancelled" });
  expect(f.requests.some((packet) => packet.method === "conversations.cancel")).toBe(true);
  f.onSend(() => f.complete("after cancel"));
  expect(await f.prompt()).toEqual({ stopReason: "end_turn" });
});

it("reports native errors with redacted account credentials and rejects unsupported inputs before send", async () => {
  const f = await fixture();
  await expect(
    f.bridge.prompt({ sessionId: f.session.sessionId, prompt: [{ type: "image", data: "x" }] }),
  ).rejects.toThrow("文本");
  expect(f.requests.some((packet) => packet.method === "conversations.send")).toBe(false);
  f.onSend(() =>
    f.emit("conversations.message.error", {
      error: { message: "provider error fixture-private-key" },
    }),
  );
  await expect(f.prompt()).rejects.toThrow("provider error <REDACTED>");
});

it("sets model and thinking on its own conversation without changing the desktop default", async () => {
  const f = await fixture();
  const changed = await f.bridge.setOption({
    sessionId: f.session.sessionId,
    configId: "model",
    value: "deep",
  });
  expect(changed.configOptions[1].options.map((item: any) => item.value)).toEqual(["low", "max"]);
  await f.bridge.setOption({
    sessionId: f.session.sessionId,
    configId: "thinking_level",
    value: "max",
  });
  for (const packet of f.requests.filter((packet) => /conversations.set/.test(packet.method || "")))
    expect(packet.params!.conversationKey).toBe(f.bridge.conversationKey);
  expect(await fs.readFile(f.configPath, "utf8")).toBe(f.source);
});

it("identifies an unsupported MCP before creating a session so Lumo can skip it and continue", async () => {
  const f = await fixture();
  const created = f.requests.filter((packet) => packet.method === "conversations.create").length;
  for (const method of ["session/new", "session/load"]) {
    await f.bridge.dispatch({
      id: method,
      method,
      params: {
        cwd: f.root,
        sessionId: f.session.sessionId,
        mcpServers: [{ name: "lumo_tools", command: "unused-tool-server", args: [], env: [] }],
      },
    });
    expect(f.output.find((packet) => packet.id === method)).toMatchObject({
      error: { code: -32001, data: { mcpServer: "lumo_tools" } },
    });
  }
  expect(f.requests.filter((packet) => packet.method === "conversations.create")).toHaveLength(
    created,
  );
  f.onSend(() => f.complete("plain message succeeds"));
  expect(await f.prompt("123")).toEqual({ stopReason: "end_turn" });
});

it("refuses a second live owner and retains the existing session and runtime", async () => {
  const f = await fixture();
  const runtime = await fs.readlink(f.bridge.runtimeLink);
  const second = f.make();
  await second.initialize();
  await expect(
    second.session({ cwd: f.root, sessionId: f.session.sessionId }, true),
  ).rejects.toThrow("其他连接");
  await second.close();
  expect(await fs.readlink(f.bridge.runtimeLink)).toBe(runtime);
  expect(
    JSON.parse(await fs.readFile(f.bridge.share + "/session.json", "utf8")).conversationKey,
  ).toBe(f.bridge.conversationKey);
});
