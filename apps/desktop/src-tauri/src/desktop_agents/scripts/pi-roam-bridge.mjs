// ACP adapter for Pi Roam's authenticated native Chord API (macOS bundle 1.10).
// Credentials remain in Roam. Only this connection's temporary sign-in is revoked.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { connect } from "node:net";
import * as fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const ID = /^pi-roam:([a-f0-9-]{36})$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

export async function localRequest(socketPath, request) {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    socket.setEncoding("utf8");
    let data = "";
    socket.setTimeout(5000, () => socket.destroy(new Error("Pi Roam 本地服务响应超时")));
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.on("data", (chunk) => {
      data += chunk;
      if (data.length > 65536) return socket.destroy(new Error("Pi Roam 本地响应过大"));
      const end = data.indexOf("\n");
      if (end < 0) return;
      try {
        resolve(JSON.parse(data.slice(0, end)));
      } catch {
        reject(new Error("Pi Roam 本地响应无效"));
      }
      socket.destroy();
    });
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("请先打开 Pi Roam，启动其本地服务，再重新检测。")));
  });
}

// Windows uses a named pipe with a server proof. Leave both the pipe naming
// and the authentication exchange to the installed Pi Roam client.
export function windowsChannel(socketPath, { askServer }) {
  return async (request) => {
    const reply = await askServer(path.dirname(socketPath), request, 5000);
    if (reply?.kind !== "answered") throw new Error("无法确认 Pi Roam 本地服务连接。");
    return reply.answer;
  };
}

export class RoamNative {
  constructor({ packageRoot, socketPath, mcpSource }) {
    Object.assign(this, { packageRoot, socketPath, mcpSource });
    this.controller = new AbortController();
    this.closed = deferred();
  }
  async open() {
    const root = this.packageRoot;
    const require = createRequire(path.join(root, "package.json"));
    const load = (file) => import(pathToFileURL(path.join(root, file)).href);
    this.v = await load("dist/src/api/v1/index.js");
    this.s = await load("dist/plugins/sessions/contract.js");
    this.p = await load("dist/plugins/providers/contract.js");
    this.e = await load("dist/plugins/environments/contract.js");
    // Same signed-in, read-only catalog descriptor used by Roam's model picker.
    this.catalog = (await load("dist/plugins/providers/own.js")).ModelProviderModels;
    const { BACKGROUND_CONTEXT, withAbortSignal } = await import(
      pathToFileURL(path.join(root, "../chord/dist/context/index.js")).href
    );
    this.background = BACKGROUND_CONTEXT;
    this.context = withAbortSignal(this.controller.signal, BACKGROUND_CONTEXT);
    this.deadline = (ms = 30000) => withAbortSignal(AbortSignal.timeout(ms), this.context);
    const { default: WebSocket } = await import(pathToFileURL(require.resolve("ws")).href);
    const request =
      process.platform === "win32"
        ? windowsChannel(this.socketPath, await load("dist/src/local-socket.js"))
        : (payload) => localRequest(this.socketPath, payload);
    let status;
    try {
      status = await request({ kind: "status" });
    } catch {
      throw new Error("请先打开 Pi Roam，启动其本地服务，再重新检测。");
    }
    if (
      status.kind !== "running" ||
      !Number.isInteger(status.port) ||
      status.port < 1 ||
      status.port > 65535
    )
      throw new Error("Pi Roam 本地服务未就绪");
    this.version = status.version;
    if (!/^1\.(10|12)\./.test(this.version || ""))
      throw new Error("此 Pi Roam 版本尚未验证，请使用 1.10.x、1.12.x 或更新 Lumo 适配器。");
    this.origin = `http://127.0.0.1:${status.port}`;
    const answer = await request({ kind: "command", name: "owner-link" });
    if (answer.kind !== "answer") throw new Error("Pi Roam 未提供原生登录入口");
    const link = new URL(answer.value);
    if (link.origin !== this.origin || link.pathname !== "/_pi-roam/sign-in/owner/" || !link.hash)
      throw new Error("Pi Roam 原生登录地址无效");
    const login = await fetch(this.origin + link.pathname, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: link.hash.slice(1) }),
    });
    this.token = (await login.json()).token;
    if (!login.ok || typeof this.token !== "string" || !this.token)
      throw new Error("Pi Roam 原生登录失败，请重试");
    this.client = this.v.createHost({ onError: () => {} });
    this.socket = new WebSocket(this.origin.replace("http:", "ws:") + "/chord", [
      "pi-roam",
      "pi.token." + this.token,
    ]);
    this.socket.on("error", () => this.controller.abort());
    this.socket.on("close", () => this.controller.abort());
    this.client.connect(
      this.v.webSocketLink(this.socket),
      { principal: { kind: "server" } },
      this.context,
    );
    await this.client.load([], this.deadline());
    const ready = deferred();
    this.holding = this.client
      .root(async (ctx) => {
        this.ctx = ctx;
        try {
          this.root = await ctx.get(this.v.Workspace, { workspace: this.v.PI_WORKSPACE });
          this.workspace = this.root.info.value.workspace;
          ready.resolve();
          await this.closed.promise;
        } catch (error) {
          ready.reject(error);
          throw error;
        }
      }, this.context)
      .catch((error) => ready.reject(error));
    await ready.promise;
  }
  async rows(source) {
    const watch = await source.watch(this.deadline());
    try {
      return watch.value.rows;
    } finally {
      await watch.stop();
    }
  }
  async first(kind, workspace = this.workspace) {
    const list = await this.ctx.get(this.v.ThingsList, { workspace, kind: kind.name, from: "" });
    const value = await this.v.until(list.list, (x) => x.rows.length > 0, this.deadline());
    return this.v.idOf(kind, value.rows[0]);
  }
  async models() {
    const list = await this.ctx.get(this.p.SessionModels, {
      workspace: this.workspace,
      agents: "new",
    });
    await this.v.until(list.complete, (x) => x, this.deadline());
    const models = [];
    for (const provider of await this.rows(list.listed)) {
      const catalog = await this.ctx.get(this.catalog, { provider: provider.provider });
      for (const model of await this.rows(catalog.models))
        models.push({
          id: `${provider.provider}/${model.model}`,
          name: `${provider.name} · ${model.name || model.model}`,
          choice: { provider: provider.provider, model: model.model, thinking: "off" },
        });
    }
    const defaults = await this.ctx.get(this.s.SessionDefaultsKind.contract, {
      workspace: this.workspace,
      thing: await this.first(this.s.SessionDefaultsKind),
    });
    const choice = this.v.withTicks(defaults, "read")?.defaults.value.model;
    return { models, choice };
  }
  async create(cwd, model) {
    const machine = await this.first(this.e.ThisDevice);
    const { workspace } = await this.v.withTicks(this.root, "make").makeWorkspace(
      {
        kind: this.s.SessionWorkspace.name,
        name: "Lumo",
        input: {
          shared: false,
          model,
          location: { kind: "folder", location: { machine, folder: cwd } },
        },
      },
      this.deadline(),
    );
    return { workspace };
  }
  async mcp(servers, cwd, authorize) {
    const module = this.mcpSource
      ? await import(
          "data:text/javascript;base64," + Buffer.from(this.mcpSource).toString("base64")
        )
      : await import("./mcp-proxy.mjs");
    const lease = new module.McpProxy({ packageRoot: this.packageRoot, authorize });
    lease.servers = await lease.open(servers, cwd);
    return lease;
  }
  async addMcp(workspace, server) {
    const { McpServerKind } = await import(
      pathToFileURL(path.join(this.packageRoot, "dist/plugins/mcp/contract.js")).href
    );
    const place = await this.ctx.get(this.v.Workspace, { workspace });
    const { thing } = await this.v.withTicks(place, "make").makeThing(
      {
        kind: McpServerKind.name,
        name: server.name.slice(0, 100),
        input: { transport: { kind: "http", url: server.url } },
      },
      this.deadline(),
    );
    return thing;
  }
  async removeMcp(workspace, ids) {
    if (!ids?.length) return;
    const place = await this.ctx.get(this.v.Workspace, { workspace });
    for (const thing of ids) {
      if (!UUID.test(thing)) throw new Error("Pi Roam MCP 标识无效");
      await this.v.withTicks(place, "move").removeThing({ thing }, this.deadline(5000));
    }
  }
  async attach(workspace) {
    this.agent = await this.ctx.get(this.s.AgentKind.contract, {
      workspace,
      thing: await this.first(this.s.AgentKind, workspace),
    });
    const conversation = await this.v.until(this.agent.main, (x) => x !== null, this.deadline());
    this.conversation = conversation;
    this.feed = await this.ctx.get(this.s.AgentConversation, { session: workspace, conversation });
    this.read = this.v.withTicks(this.feed, "read");
    this.send = this.v.withTicks(this.feed, "send");
    this.stop = this.v.withTicks(this.feed, "stop");
    if (!this.read || !this.send || !this.stop)
      throw new Error("Pi Roam 会话缺少读取、发送或停止权限");
    return this.view();
  }
  view() {
    return this.v.until(this.read.view, (x) => x !== null, this.deadline());
  }
  async configure(model) {
    await this.v
      .withTicks(this.agent, "configure")
      .setModel({ conversation: this.conversation, model }, this.deadline());
    await this.v.until(
      this.agent.model,
      (x) =>
        x?.provider === model.provider &&
        x?.model === model.model &&
        x?.thinking === model.thinking,
      this.deadline(),
    );
  }
  submit(text, requestId) {
    return this.send.submit({ parts: [text], whenBusy: "followUp", requestId }, this.deadline());
  }
  async abort() {
    await this.stop.abort(undefined, this.deadline(5000));
    await this.v.until(
      this.read.view,
      (value) => value !== null && !value.docs?.["pi.live"]?.run,
      this.deadline(5000),
    );
  }
  observe(callback, signal) {
    // until owns and releases the watch; a false predicate observes every revision.
    const context = this.deadline(24 * 60 * 60 * 1000);
    const abort = () => this.turnController.abort();
    this.turnController = new AbortController();
    signal.addEventListener("abort", abort, { once: true });
    return import(pathToFileURL(path.join(this.packageRoot, "../chord/dist/context/index.js")).href)
      .then(({ withAbortSignal }) =>
        this.v.until(
          this.read.view,
          (value) => {
            callback(value);
            return false;
          },
          withAbortSignal(this.turnController.signal, context),
        ),
      )
      .finally(() => signal.removeEventListener("abort", abort));
  }
  async close() {
    this.closed.resolve();
    if (this.client) await this.client.close(this.background).catch(() => {});
    this.socket?.terminate();
    this.controller.abort();
    if (this.token && this.origin)
      await fetch(this.origin + this.v.SIGN_OUT_PATH, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(2000),
        headers: { Authorization: "Bearer " + this.token },
      }).catch(() => {});
    this.token = undefined;
  }
}

// Convert only the current turn. Entry ids prevent replay and stable part keys
// prevent a streamed partial from appearing twice when it becomes committed.
export class RoamTurn {
  constructor(baseline, emit) {
    this.baseline = Math.max(0, ...(baseline.entries || []).map((x) => x.id));
    this.emit = emit;
    this.parts = new Map();
  }
  message(message, key) {
    if (message?.role !== "assistant") return;
    for (const [i, part] of (message.content || []).entries()) {
      const id = `${key}:${i}`;
      if (part.type === "text" || part.type === "thinking") {
        const value = part.text ?? part.thinking;
        const before = this.parts.get(id) || "";
        if (typeof value === "string" && value.startsWith(before)) {
          const text = value.slice(before.length);
          this.parts.set(id, value);
          if (text)
            this.emit({
              sessionUpdate: part.type === "text" ? "agent_message_chunk" : "agent_thought_chunk",
              content: { type: "text", text },
            });
        }
      } else if (part.type === "toolCall" && !this.parts.has(id)) {
        this.parts.set(id, true);
        this.emit({
          sessionUpdate: "tool_call",
          toolCallId: part.id,
          title: part.name,
          status: "in_progress",
          rawInput: part.arguments,
        });
      }
    }
  }
  accept(view) {
    if (!view) return false;
    const live = view.docs?.["pi.live"] || {};
    const entries = (view.entries || []).filter((x) => x.id > this.baseline);
    if (live.run || entries.some((x) => x.kind === "pi.harness.input")) this.started = true;
    for (const entry of entries) {
      if (entry.kind === "pi.assistant")
        for (const message of entry.model || [])
          this.message(message, message.timestamp || entry.id);
      if (entry.kind === "pi.toolResult" || entry.kind === "pi.tool-result")
        for (const result of entry.model || []) {
          const key = `result:${entry.id}`;
          if (!this.parts.has(key)) {
            this.parts.set(key, true);
            this.emit({
              sessionUpdate: "tool_call_update",
              toolCallId: result.toolCallId,
              status: result.isError ? "failed" : "completed",
              rawOutput: result.content,
            });
          }
        }
    }
    if (live.generation?.message)
      this.message(live.generation.message, live.generation.message.timestamp);
    if (this.started && !live.run) {
      if (live.runFailure)
        throw new Error(live.runFailure.detail || live.runFailure.reason || "Pi Roam 模型请求失败");
      return true;
    }
    return false;
  }
}

export class PiRoamBridge {
  constructor({ native, stateRoot, output }) {
    Object.assign(this, { native, stateRoot, output });
    this.permissions = new Map();
  }
  async initialize() {
    await this.native.open();
    const { models, choice } = await this.native.models();
    this.models = models;
    this.model =
      models.find((m) => m.choice.provider === choice?.provider && m.choice.model === choice?.model)
        ?.id || models[0]?.id;
    this.thinking = choice?.thinking || "off";
    return {
      protocolVersion: 1,
      agentInfo: { name: "Pi Roam", version: this.native.version },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: {},
        mcpCapabilities: { http: true, sse: true },
      },
      authMethods: [],
    };
  }
  options() {
    return [
      {
        id: "model",
        category: "model",
        name: "模型",
        type: "select",
        currentValue: this.model || "",
        options: this.models.map((m) => ({ value: m.id, name: m.name })),
      },
    ];
  }
  async session(params, load) {
    if (this.active) throw new Error("Pi Roam 正在回答中");
    const match = load ? ID.exec(params.sessionId || "") : null;
    if (load && (!match || !UUID.test(match[1])))
      throw new Error("请使用 Lumo 创建的 Pi Roam 会话");
    const cwd = await fs.realpath(params.cwd);
    const id = load ? match[1] : randomUUID();
    const file = path.join(this.stateRoot, id + ".json");
    const saved = load
      ? JSON.parse(await fs.readFile(file, "utf8"))
      : { cwd, model: this.model, thinking: this.thinking };
    if (saved.cwd !== cwd) throw new Error("Pi Roam 续聊工作目录与原会话不一致");
    if (load && saved.workspace && !UUID.test(saved.workspace))
      throw new Error("Pi Roam 原生会话标识无效");
    const mcp = params.mcpServers?.length
      ? await this.native.mcp(params.mcpServers, cwd, (...args) => this.authorize(...args))
      : undefined;
    try {
      await this.releaseMcp();
    } catch (error) {
      await mcp?.close();
      throw error;
    }
    Object.assign(this, { cwd, file, saved, mcp, sessionId: `pi-roam:${id}` });
    this.attached = false;
    if (load) {
      this.model = this.saved.model;
      this.thinking = this.saved.thinking || "off";
    }
    return { sessionId: this.sessionId, configOptions: this.options() };
  }
  check(params) {
    if (!this.sessionId || params.sessionId !== this.sessionId)
      throw new Error("Pi Roam 会话标识不匹配");
  }
  choice() {
    const item = this.models.find((m) => m.id === this.model);
    if (!item) throw new Error("请先在 Pi Roam 中配置可用模型，再刷新模型列表");
    return { ...item.choice, thinking: this.thinking };
  }
  async save() {
    await fs.mkdir(this.stateRoot, { recursive: true, mode: 0o700 });
    const temp = this.file + "." + randomUUID();
    try {
      await fs.writeFile(temp, JSON.stringify(this.saved), { mode: 0o600 });
      await fs.rename(temp, this.file);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  async attach() {
    if (this.attached) return;
    if (!this.saved.workspace) {
      this.saved = { ...this.saved, ...(await this.native.create(this.cwd, this.choice())) };
      await this.save();
    }
    // Stale endpoint ids can remain after an unclean exit. They belong only to
    // this Lumo-created private workspace; global/native MCP is never removed.
    await this.native.removeMcp(this.saved.workspace, this.saved.mcpThings);
    this.saved.mcpThings = [];
    await this.save();
    for (const server of this.mcp?.servers || []) {
      this.saved.mcpThings.push(await this.native.addMcp(this.saved.workspace, server));
      await this.save();
    }
    await this.native.attach(this.saved.workspace);
    this.attached = true;
  }
  async setOption(params) {
    this.check(params);
    if (this.active) throw new Error("请在 Pi Roam 回答结束后切换模型");
    const value = params.value || params.modelId;
    if (
      (params.configId && params.configId !== "model") ||
      !this.models.some((m) => m.id === value)
    )
      throw new Error("Pi Roam 不支持此模型选项");
    this.model = value;
    this.thinking = "off";
    if (this.attached) await this.native.configure(this.choice());
    Object.assign(this.saved, { model: this.model, thinking: this.thinking });
    await this.save();
    return { configOptions: this.options() };
  }
  async prompt(params) {
    this.check(params);
    if (this.active) throw new Error("Pi Roam 正在回答中");
    if (!Array.isArray(params.prompt) || params.prompt.some((p) => p.type !== "text"))
      throw new Error("Pi Roam 连接当前仅支持文本输入");
    const text = params.prompt.map((p) => p.text).join("\n");
    if (!text.trim()) throw new Error("请输入消息");
    const active = { ...deferred(), controller: new AbortController() };
    this.active = active;
    active.promise.catch(() => {});
    try {
      await this.attach();
      if (active.cancelled) return await active.promise;
      await this.native.configure(this.choice());
      const baseline = await this.native.view();
      if (active.cancelled) return await active.promise;
      if (baseline.docs?.["pi.live"]?.run)
        throw new Error("Pi Roam 原生会话仍在执行，请先停止或等待完成");
      const turn = new RoamTurn(baseline, (update) =>
        this.output({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: this.sessionId, update },
        }),
      );
      const observe = this.native
        .observe((view) => {
          try {
            if (!active.cancelled && turn.accept(view)) active.resolve({ stopReason: "end_turn" });
          } catch (error) {
            active.reject(error);
          }
        }, active.controller.signal)
        .catch(() => {
          if (!active.cancelled && !active.controller.signal.aborted)
            active.reject(new Error("Pi Roam 连接已中断，请重试。"));
        });
      try {
        if (!active.cancelled) {
          active.submission = this.native.submit(text, randomUUID());
          await active.submission.catch((error) => {
            if (!active.cancelled) throw error;
          });
        }
        return await active.promise;
      } finally {
        active.controller.abort();
        await observe;
      }
    } finally {
      if (this.active === active) this.active = undefined;
    }
  }
  async cancel(params) {
    this.check(params);
    if (!this.active) return;
    const active = this.active;
    active.cancelled = true;
    for (const pending of this.permissions.values()) pending.reject(new Error("MCP 已取消"));
    active.stop ??= (async () => {
      if (active.submission) {
        // A Stop sent first can acknowledge idle before the submitted turn starts.
        await active.submission.catch(() => {});
        await this.native.abort();
      }
      active.resolve({ stopReason: "cancelled" });
    })().catch((error) => {
      active.reject(error);
      throw error;
    });
    await active.stop;
  }
  async close() {
    if (this.active) await this.cancel({ sessionId: this.sessionId }).catch(() => {});
    await this.releaseMcp().catch(() => {});
    await this.native.close();
  }
  async releaseMcp() {
    for (const pending of this.permissions.values()) pending.reject(new Error("MCP 连接已关闭"));
    await this.mcp?.close();
    this.mcp = undefined;
    if (this.saved?.workspace && this.saved.mcpThings?.length) {
      await this.native.removeMcp(this.saved.workspace, this.saved.mcpThings);
      this.saved.mcpThings = [];
      await this.save();
    }
  }
  async authorize(server, tool, input, signal) {
    if (!this.active || this.active.cancelled) throw new Error("MCP 当前没有执行中的任务");
    const id = "mcp:" + randomUUID();
    const pending = deferred();
    const abort = () => pending.reject(new Error("MCP 已取消"));
    const timer = setTimeout(abort, 120000);
    this.permissions.set(id, pending);
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      this.output({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: {
          sessionId: this.sessionId,
          toolCall: {
            toolCallId: id,
            title: `${server} / ${tool.name}`,
            kind: "other",
            status: "pending",
            rawInput: input,
          },
          options: [
            { optionId: "allow", name: "允许一次", kind: "allow_once" },
            { optionId: "deny", name: "拒绝", kind: "reject_once" },
          ],
        },
      });
      const response = await pending.promise;
      if (response?.outcome?.outcome !== "selected" || response.outcome.optionId !== "allow")
        throw new Error("MCP 调用未获授权");
    } finally {
      clearTimeout(timer);
      this.permissions.delete(id);
      signal.removeEventListener("abort", abort);
    }
  }
  async dispatch(packet) {
    if (!packet.method) {
      const pending = this.permissions.get(packet.id);
      if (packet.error) pending?.reject(new Error("MCP 调用未获授权"));
      else pending?.resolve(packet.result);
      return;
    }
    try {
      const p = packet.params || {};
      let result;
      switch (packet.method) {
        case "initialize":
          result = await this.initialize();
          break;
        case "session/new":
          result = await this.session(p, false);
          break;
        case "session/load":
          result = await this.session(p, true);
          break;
        case "session/set_config_option":
        case "session/set_model":
          result = await this.setOption(p);
          break;
        case "session/prompt":
          result = await this.prompt(p);
          break;
        case "session/cancel":
          await this.cancel(p);
          result = {};
          break;
        default:
          throw new Error("Pi Roam 连接不支持此 ACP 方法");
      }
      if (packet.id !== undefined) this.output({ jsonrpc: "2.0", id: packet.id, result });
    } catch (error) {
      // Native errors may include auth-bearing URLs; expose only known errors
      // and remove this connection's bearer if quoted in a vendor error.
      let message = String(error.message || "Pi Roam 请求失败");
      if (this.native.token) message = message.split(this.native.token).join("<REDACTED>");
      message = message.replace(
        /pi\.token\.[^\s"']+|Bearer\s+[^\s"']+|https?:\/\/[^\s"']*sign-in[^\s"']*/gi,
        "<REDACTED>",
      );
      if (packet.id !== undefined)
        this.output({
          jsonrpc: "2.0",
          id: packet.id,
          error: {
            code: error.mcpServer ? -32001 : -32000,
            message,
            ...(error.mcpServer ? { data: { mcpServer: error.mcpServer } } : {}),
          },
        });
    }
  }
}

if (process.argv[1] === "--lumo-pi-roam") {
  process.umask(0o077);
  const [, , packageRoot, socketPath, stateRoot, mcpSource] = process.argv;
  const bridge = new PiRoamBridge({
    native: new RoamNative({ packageRoot, socketPath, mcpSource }),
    stateRoot,
    output: (packet) => process.stdout.write(JSON.stringify(packet) + "\n"),
  });
  let closing;
  const close = () => (closing ||= bridge.close().finally(() => process.exit(0)));
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on("line", (line) => {
    if (Buffer.byteLength(line) > 16 * 1024 * 1024) {
      void close();
      return;
    }
    try {
      void bridge.dispatch(JSON.parse(line));
    } catch {
      /* No raw protocol input in logs. */
    }
  });
  input.on("close", close);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, close);
}
