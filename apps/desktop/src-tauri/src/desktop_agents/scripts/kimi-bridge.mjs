// Standalone ACP launcher for the native control service bundled with Kimi chat on macOS.
// Only the vendor launcher and its public control RPC are used; no private JS imports.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const LIMIT = 16 * 1024 * 1024;
const SESSION =
  /^kimi-desktop:([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;

export class Frames {
  buffer = Buffer.alloc(0);
  constructor(receive) {
    this.receive = receive;
  }
  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) {
        if (this.buffer.length > 4096) throw new Error("Kimi control header exceeds limit");
        return;
      }
      const match = /^Content-Length:\s*(\d+)\r?$/im.exec(this.buffer.subarray(0, end).toString());
      const length = match ? Number(match[1]) : NaN;
      if (!Number.isSafeInteger(length) || length < 1 || length > LIMIT)
        throw new Error("Invalid Kimi control frame");
      if (this.buffer.length < end + 4 + length) return;
      const packet = JSON.parse(this.buffer.subarray(end + 4, end + 4 + length).toString());
      this.buffer = this.buffer.subarray(end + 4 + length);
      this.receive(packet);
    }
  }
}

export class NativeControl {
  next = 0;
  pending = new Map();
  constructor(child, notify, failed) {
    this.child = child;
    this.exited = new Promise((resolve) => child.once("exit", resolve));
    const reject = (error) => {
      this.error = error;
      for (const request of this.pending.values()) request.reject(error);
      this.pending.clear();
      failed(error);
    };
    const frames = new Frames((packet) => {
      if (packet.id !== undefined && this.pending.has(packet.id)) {
        const request = this.pending.get(packet.id);
        this.pending.delete(packet.id);
        if (packet.error)
          request.reject(new Error(packet.error.message || "Kimi control request failed"));
        else request.resolve(packet.result);
      } else if (packet.method) notify(packet);
    });
    child.stdio[4].on("data", (chunk) => {
      try {
        frames.push(chunk);
      } catch (error) {
        reject(error);
        child.kill("SIGTERM");
      }
    });
    child.stdio[3].on("error", reject);
    child.once("error", reject);
    child.once("exit", () =>
      reject(new Error("Kimi 本地后台已退出，请重试或在 Kimi 中检查登录状态。")),
    );
    // Vendor logs are not ACP and may contain credentials. Drain without forwarding.
    child.stdout.resume();
    child.stderr.resume();
  }
  async call(method, params = {}) {
    if (this.error) throw this.error;
    const id = ++this.next;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`Kimi ${method} 超时`));
        }, 30000);
        this.pending.set(id, { resolve, reject });
        const data = JSON.stringify({ jsonrpc: "2.0", id, method, params });
        this.child.stdio[3].write(`Content-Length: ${Buffer.byteLength(data)}\r\n\r\n${data}`);
      });
    } finally {
      clearTimeout(timer);
    }
  }
  async close() {
    this.child.kill("SIGTERM");
    let timer;
    await Promise.race([
      this.exited,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          this.child.kill("SIGKILL");
          resolve();
        }, 3500);
      }),
    ]);
    clearTimeout(timer);
  }
}

export function writeAcp(packet, stream = process.stdout) {
  stream.write(JSON.stringify(packet) + "\n");
}

// These are ACP protocol tags and correlation IDs supplied by Lumo or the
// bridge. Identically named fields inside native tool data are untrusted.
const ACP_FIELDS = new Set([
  "jsonrpc",
  "method",
  "id",
  "sessionId",
  "sessionUpdate",
  "stopReason",
  "status",
  "optionId",
  "category",
  "kind",
  "type",
]);

export class KimiBridge {
  constructor({ resources, configPath, stateRoot, output = writeAcp, spawnNative = spawn }) {
    Object.assign(this, { resources, configPath, stateRoot, spawnNative });
    this.output = (packet) => output(this.redactPacket(packet));
    this.clientRequests = new Map();
    this.clientSequence = 0;
    this.secretValues = [];
  }
  redact(text) {
    return this.secretValues.reduce((s, value) => s.split(value).join("<REDACTED>"), String(text));
  }
  // Match native strings before the ACP writer escapes quotes, backslashes and control
  // characters. Copy nested tool and approval data without changing native state.
  redactPacket(value, toolData = false) {
    if (typeof value === "string") return this.redact(value);
    if (Array.isArray(value)) return value.map((item) => this.redactPacket(item, toolData));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
          if (!toolData && ACP_FIELDS.has(key)) return [key, item];
          return [
            toolData ? this.redact(key) : key,
            this.redactPacket(item, toolData || key === "rawInput" || key === "rawOutput"),
          ];
        }),
      );
    return value;
  }
  // Snapshots are cumulative. Keep only a possible credential prefix for the
  // next snapshot; never split an already complete match between ACP chunks.
  readyLength(text) {
    if (!this.secretValues.length) return text.length;
    let i = 0;
    while (i < text.length) {
      const match = this.secretValues.find(
        (value) =>
          text.startsWith(value, i) ||
          (i + value.length > text.length && value.startsWith(text.slice(i))),
      );
      if (!match) i++;
      else if (i + match.length > text.length) break;
      else i += match.length;
    }
    return i;
  }
  async readConfig() {
    let source;
    try {
      source = JSON.parse(await fs.readFile(this.configPath, "utf8"));
    } catch {
      throw new Error("请先在 Kimi 聊天桌面版中登录，并打开一次本地 Agent，再重新检测。");
    }
    const secrets = new Set(this.secretValues);
    const collect = (value, key = "", inCredentials = false) => {
      if (
        typeof value === "string" &&
        /key|token|secret|password|cookie|authorization/i.test(key) &&
        value.length > (inCredentials ? 0 : 5)
      ) {
        secrets.add(value);
        // Native tool arguments can themselves be JSON embedded in a string.
        secrets.add(JSON.stringify(value).slice(1, -1));
      } else if (value && typeof value === "object")
        for (const [k, v] of Object.entries(value))
          collect(v, Array.isArray(value) ? key : k, inCredentials || k === "credentials");
    };
    collect(source);
    // A shorter credential may be a prefix of another one.
    this.secretValues = [...secrets].sort((a, b) => b.length - a.length);
    return source;
  }
  async boot(share, cwd, persistent = false) {
    const source = await this.readConfig();
    await fs.mkdir(share, { recursive: true, mode: 0o700 });
    this.temporary = await fs.mkdtemp(path.join(tmpdir(), "lumo-kimi-"));
    const runtime = path.join(this.temporary, "kernel");
    const home = path.join(runtime, "home");
    await fs.mkdir(runtime, { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(share, "daimon/runtime"), { recursive: true, mode: 0o700 });
    if (persistent) {
      // Stable logical paths let the vendor restore its own transcript. Generated
      // credential files live in the temporary runtime; only session data survives.
      const lockPath = path.join(share, "bridge.lock");
      try {
        this.lock = await fs.open(lockPath, "wx", 0o600);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        const pid = Number(await fs.readFile(lockPath, "utf8"));
        if (!Number.isSafeInteger(pid) || pid < 1)
          throw new Error("Kimi 会话正在启动，请稍后重试。");
        try {
          process.kill(pid, 0);
          throw new Error("Kimi 会话正在其他连接中使用。");
        } catch (check) {
          if (check.code !== "ESRCH") throw check;
        }
        await fs.unlink(lockPath);
        this.lock = await fs.open(lockPath, "wx", 0o600);
      }
      this.lockPath = lockPath;
      await this.lock.writeFile(String(process.pid));
      const target = path.join(share, "kernel-home");
      await fs.mkdir(target, { recursive: true, mode: 0o700 });
      await fs.symlink(target, home);
      this.configLink = path.join(target, "config.toml");
      try {
        await fs.unlink(this.configLink);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      const configTarget = path.join(this.temporary, "kernel-config.toml");
      await fs.writeFile(configTarget, "", { mode: 0o600 });
      await fs.symlink(configTarget, this.configLink);
    } else await fs.mkdir(home, { recursive: true, mode: 0o700 });
    const runtimeLink = path.join(share, "daimon/runtime/kimi-code");
    try {
      await fs.unlink(runtimeLink);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await fs.symlink(runtime, runtimeLink);
    this.runtimeLink = runtimeLink;
    const agentFile = path.join(runtimeLink, "config.toml");
    // The native runner expects an agent configuration file before it synchronizes models.
    await fs.writeFile(agentFile, "", { mode: 0o600 });
    source.agents = {
      default: "main",
      defaults: { agentFile, approvalMode: "manual", model: source.agents?.defaults?.model },
      entries: {
        main: {
          workDir: cwd,
          agentDir: path.join(share, "daimon/agents/main/agent"),
          sessionNamespace: "lumo",
        },
      },
    };
    source.control = { enabled: true };
    // Credentials and model definitions come from the app. Other desktop
    // integrations (channels, automations, MCP) are not copied into Lumo.
    const config = {
      credentials: source.credentials,
      model: source.model,
      kimiCode: source.kimiCode,
      agents: source.agents,
      control: source.control,
      features: { memory: false, "memory.dream": false },
    };
    const overlay = path.join(this.temporary, "config.json");
    await fs.writeFile(overlay, JSON.stringify(config), { mode: 0o600 });
    const child = this.spawnNative(
      path.join(this.resources, "daimon-bundle/bin/kimi-daimon"),
      [
        "--node",
        path.join(this.resources, "runtime/node"),
        "run",
        "--config",
        overlay,
        "--control",
        "--control-transport",
        "fd-rpc-only",
      ],
      {
        cwd,
        env: { ...process.env, KIMI_SHARE_DIR: share },
        stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
      },
    );
    this.native = new NativeControl(
      child,
      (packet) => this.notification(packet),
      (error) => this.finish(error),
    );
    await this.native.call("runtime.status");
    this.models = await this.native.call("models.list");
    this.model = this.models.current;
    this.effort = source.model?.thinkingLevel;
    this.modelDetails = (await this.native.call("conversations.getKimiModelList")).models;
  }
  async initialize() {
    this.probe = await fs.mkdtemp(path.join(tmpdir(), "lumo-kimi-probe-"));
    await this.boot(this.probe, process.cwd());
    const metadata = JSON.parse(
      await fs.readFile(path.join(this.resources, "daimon-bundle/bundle.json"), "utf8"),
    );
    return {
      protocolVersion: 1,
      agentInfo: { name: "Kimi 桌面版", version: metadata.version || "1.0.0" },
      agentCapabilities: { loadSession: true, promptCapabilities: {}, mcpCapabilities: {} },
      authMethods: [],
    };
  }
  options() {
    const model = this.models.models.find((item) => item.alias === this.model);
    const details = this.modelDetails.find((item) => item.model === model?.id);
    const options = [
      {
        id: "model",
        category: "model",
        name: "模型",
        type: "select",
        currentValue: this.model,
        options: this.models.models.map((item) => ({
          value: item.alias,
          name: item.label || item.alias,
          description: item.description,
        })),
      },
    ];
    if (details?.supportEfforts?.length)
      options.push({
        id: "thinking_level",
        category: "thought_level",
        name: "思考深度",
        type: "select",
        currentValue: this.effort || details.defaultEffort,
        defaultValue: details.defaultEffort,
        options: details.supportEfforts.map((value) => ({ value, name: value })),
      });
    return options;
  }
  async session(params, load) {
    if (this.active) throw new Error("Kimi 会话正在回答中");
    if (params.mcpServers?.length) {
      // Lumo retries session creation after skipping the named optional server.
      // Reject before changing native state, for both new and restored sessions.
      throw Object.assign(
        new Error(
          "Kimi 聊天版不支持自定义 MCP。请使用 Kimi Code（kimi acp）连接 Lumo，以使用 MCP 和 Skill。",
        ),
        {
          mcpServer: params.mcpServers[0].name,
        },
      );
    }
    const cwd = await fs.realpath(params.cwd);
    const match = load ? SESSION.exec(params.sessionId || "") : null;
    if (load && !match) throw new Error("这不是 Lumo 创建的 Kimi 聊天版会话，请新建会话。");
    const id = load ? match[1] : randomUUID();
    const share = path.join(this.stateRoot, id);
    let saved;
    if (load) {
      saved = JSON.parse(await fs.readFile(path.join(share, "session.json"), "utf8"));
      if (saved.cwd !== cwd) throw new Error("Kimi 续聊工作目录与原会话不一致。");
      if (!saved.conversationKey?.startsWith(`lumo:${id}:conversation:`))
        throw new Error("Kimi 原生会话标识无效");
    }
    await this.stopNative();
    if (this.share && this.discardShare && !this.used)
      await fs.rm(this.share, { recursive: true, force: true });
    this.share = share;
    this.discardShare = !load;
    this.used = load;
    this.sessionId = `kimi-desktop:${id}`;
    await this.boot(share, cwd, true);
    if (load) {
      this.conversationKey = saved.conversationKey;
      this.model = saved.model || this.model;
      this.effort = saved.effort || this.effort;
    } else {
      const result = await this.native.call("conversations.create", {
        sessionKey: `lumo:${id}`,
        origin: "client",
        activate: false,
        workspacePath: cwd,
      });
      this.conversationKey = result.conversation.conversationKey;
    }
    this.saved = {
      cwd,
      conversationKey: this.conversationKey,
      model: this.model,
      effort: this.effort,
    };
    await this.save();
    return { sessionId: this.sessionId, configOptions: this.options() };
  }
  async save() {
    await fs.writeFile(path.join(this.share, "session.json"), JSON.stringify(this.saved), {
      mode: 0o600,
    });
  }
  checkSession(params) {
    if (!this.sessionId || params.sessionId !== this.sessionId)
      throw new Error("Kimi 会话标识不匹配");
  }
  async setOption(params) {
    this.checkSession(params);
    if (this.active) throw new Error("请在 Kimi 回答结束后切换模型");
    const option = params.configId || "model",
      value = params.value || params.modelId;
    const menu = this.options().find((item) => item.id === option);
    if (!menu?.options.some((item) => item.value === value))
      throw new Error("Kimi 不支持此模型或思考深度");
    const model = option === "model";
    await this.native.call(model ? "conversations.setModel" : "conversations.setThinking", {
      conversationKey: this.conversationKey,
      [model ? "modelAlias" : "thinkingLevel"]: value,
    });
    if (model) {
      this.model = value;
      this.effort = undefined;
    } else this.effort = value;
    Object.assign(this.saved, { model: this.model, effort: this.effort });
    await this.save();
    return { configOptions: this.options() };
  }
  async prompt(params) {
    this.checkSession(params);
    if (this.active) throw new Error("Kimi 会话正在回答中");
    if (!Array.isArray(params.prompt) || params.prompt.some((part) => part.type !== "text"))
      throw new Error("Kimi 聊天版连接当前仅支持文本输入");
    const text = params.prompt.map((part) => part.text).join("\n");
    if (!text.trim()) throw new Error("请输入消息");
    const result = new Promise((resolve, reject) => {
      this.active = { resolve, reject, parts: new Map(), tails: new Map(), pending: [] };
    });
    // Install the listener before send: native notifications can precede its reply.
    const active = this.active;
    this.used = true;
    try {
      const accepted = await this.native.call("conversations.send", {
        conversationKey: this.conversationKey,
        text,
        permissionMode: "manual",
        modelAlias: this.model,
        ...(this.effort ? { thinkingLevel: this.effort } : {}),
      });
      active.turnId = accepted.turnId;
      for (const packet of active.pending) this.notification(packet);
      active.pending = [];
    } catch (error) {
      this.finish(error);
    }
    return result;
  }
  update(update) {
    this.output({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: this.sessionId, update },
    });
  }
  textChunk(sessionUpdate, text) {
    if (text) this.update({ sessionUpdate, content: { type: "text", text } });
  }
  notification(packet) {
    const active = this.active,
      p = packet.params || {};
    if (!active) return;
    if (!active.turnId) {
      active.pending.push(packet);
      return;
    }
    if (packet.method === "interaction.pending") {
      const interaction = p.interaction;
      if (interaction?.turn?.conversationKey !== this.conversationKey) return;
      void this.permission(interaction, active).catch((error) => {
        if (this.active === active) this.finish(error);
      });
      return;
    }
    if (p.conversationKey !== this.conversationKey || p.turnId !== active.turnId) return;
    if (
      [
        "conversations.message.snapshot",
        "conversations.message.complete",
        "conversations.message.upsert",
      ].includes(packet.method)
    ) {
      if (p.message?.role === "assistant")
        for (const [index, part] of (p.message.parts || []).entries()) {
          const key = `${p.message.id}:${index}`;
          if (part.kind === "text" || part.kind === "reasoning") {
            const previous = active.parts.get(key) || "";
            if (typeof part.text === "string" && part.text.startsWith(previous)) {
              const channel = part.kind === "text" ? "agent_message_chunk" : "agent_thought_chunk";
              const text = (active.tails.get(channel) || "") + part.text.slice(previous.length);
              active.parts.set(key, part.text);
              const end = this.readyLength(text);
              this.textChunk(channel, text.slice(0, end));
              active.tails.set(channel, text.slice(end));
            }
          } else if (part.kind === "tool-call" || part.kind === "tool-result") {
            const toolKey = `tool:${part.toolCallId}`;
            const signature = JSON.stringify(part);
            if (active.parts.get(key) !== signature) {
              this.update({
                sessionUpdate: active.parts.has(toolKey) ? "tool_call_update" : "tool_call",
                toolCallId: part.toolCallId,
                ...(part.toolName ? { title: part.toolName } : {}),
                status:
                  part.kind === "tool-call" ? "in_progress" : part.isError ? "failed" : "completed",
                ...(part.args ? { rawInput: part.args } : {}),
                ...(part.kind === "tool-result" ? { rawOutput: part.output } : {}),
              });
              active.parts.set(key, signature);
              active.parts.set(toolKey, true);
            }
          }
        }
      if (packet.method === "conversations.message.complete") {
        for (const [channel, tail] of active.tails) this.textChunk(channel, tail);
        this.finish(null, "end_turn");
      }
    } else if (packet.method === "conversations.message.error")
      this.finish(new Error(p.error?.message || "Kimi 模型请求失败"));
    else if (packet.method === "conversations.message.cancelled") this.finish(null, "cancelled");
  }
  async permission(interaction, active) {
    if (!["tool-approval", "plan-review"].includes(interaction.kind)) {
      await this.native.call("interaction.cancel", {
        interactionId: interaction.id,
        reason: "Lumo 暂不支持此类 Kimi 交互，请在 Kimi 应用中完成。",
      });
      return;
    }
    const payload = interaction.payload || {};
    const id = `kimi-permission-${++this.clientSequence}`;
    const answer = new Promise((resolve) => this.clientRequests.set(id, resolve));
    this.output({
      jsonrpc: "2.0",
      id,
      method: "session/request_permission",
      params: {
        sessionId: this.sessionId,
        toolCall: {
          toolCallId: payload.toolCallId || interaction.id,
          title: payload.message || payload.toolName || "Kimi 请求执行操作",
          rawInput: payload,
        },
        options: [
          { optionId: "allow", name: "允许一次", kind: "allow_once" },
          { optionId: "reject", name: "拒绝", kind: "reject_once" },
        ],
      },
    });
    const response = await answer;
    if (this.active !== active) return;
    const decision =
      response?.outcome?.outcome === "selected" && response.outcome.optionId === "allow"
        ? "approved"
        : "rejected";
    await this.native.call("interaction.respond", {
      interactionId: interaction.id,
      response: { decision },
    });
  }
  finish(error, stopReason = "cancelled") {
    if (!this.active) return;
    const active = this.active;
    this.active = undefined;
    for (const resolve of this.clientRequests.values())
      resolve({ outcome: { outcome: "cancelled" } });
    this.clientRequests.clear();
    if (error) active.reject(new Error(this.redact(error.message)));
    else active.resolve({ stopReason });
  }
  async cancel(params) {
    this.checkSession(params);
    if (this.active)
      await this.native.call("conversations.cancel", { conversationKey: this.conversationKey });
  }
  async stopNative() {
    const native = this.native;
    this.native = undefined;
    if (native) await native.close();
    if (this.configLink) {
      await fs.unlink(this.configLink).catch(() => {});
      this.configLink = undefined;
    }
    if (this.runtimeLink) {
      await fs.unlink(this.runtimeLink).catch(() => {});
      this.runtimeLink = undefined;
    }
    if (this.lock) {
      await this.lock.close();
      this.lock = undefined;
      await fs.unlink(this.lockPath).catch(() => {});
    }
    if (this.temporary) {
      await fs.rm(this.temporary, { recursive: true, force: true });
      this.temporary = undefined;
    }
    if (this.probe) {
      await fs.rm(this.probe, { recursive: true, force: true });
      this.probe = undefined;
    }
  }
  async close() {
    if (this.active) await this.cancel({ sessionId: this.sessionId }).catch(() => {});
    await this.stopNative();
    if (this.share && this.discardShare && !this.used)
      await fs.rm(this.share, { recursive: true, force: true });
  }
  async dispatch(packet) {
    if (!packet.method) {
      this.clientRequests.get(packet.id)?.(packet.result);
      this.clientRequests.delete(packet.id);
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
          this.used = true;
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
          throw new Error("Kimi 聊天版连接不支持此 ACP 方法");
      }
      if (packet.id !== undefined) this.output({ jsonrpc: "2.0", id: packet.id, result });
    } catch (error) {
      if (packet.id !== undefined)
        this.output({
          jsonrpc: "2.0",
          id: packet.id,
          error: {
            code: error.mcpServer ? -32001 : -32000,
            message: error.message,
            ...(error.mcpServer ? { data: { mcpServer: error.mcpServer } } : {}),
          },
        });
    }
  }
}

if (process.argv[1] === "--lumo-kimi") {
  process.umask(0o077);
  const [, , resources, configPath, stateRoot] = process.argv;
  const bridge = new KimiBridge({
    resources,
    configPath,
    stateRoot,
  });
  let closing;
  const close = () => (closing ||= bridge.close().finally(() => process.exit(0)));
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on("line", (line) => {
    if (Buffer.byteLength(line) > LIMIT) {
      void close();
      return;
    }
    try {
      void bridge.dispatch(JSON.parse(line));
    } catch {
      /* Ignore unrelated stdout noise from clients. */
    }
  });
  input.on("close", close);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, close);
}
