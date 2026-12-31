// Deterministic ACP agent: exercise the actual deferred MCP tools, and assert
// memory reaches a fresh provider context. This does not measure model quality.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const sessions = new Map();
let sequence = 0;
function connect(server) {
  const child = spawn(server.command, server.args, {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...process.env,
      ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
    },
  });
  let id = 0;
  const pending = new Map();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    const p = pending.get(message.id);
    if (!p) return;
    pending.delete(message.id);
    clearTimeout(p.timer);
    if (message.error) p.reject(Error(JSON.stringify(message.error)));
    else p.resolve(message.result);
  });
  child.on("exit", () => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error("MCP exited"));
    }
    pending.clear();
  });
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(Error("MCP timeout"));
      }, 10000);
      pending.set(key, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: key, method, params }) + "\n");
    });
  return { rpc, close: () => child.kill() };
}
async function run(params) {
  const prompt = params.prompt
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  const sourceRunId = prompt.match(
    /<lumo-memory-source>sourceRunId=([^<\s]+)<\/lumo-memory-source>/,
  )?.[1];
  assert.ok(sourceRunId, "current source identity missing from actual Agent input");
  const connection = connect(sessions.get(params.sessionId));
  try {
    await connection.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "memory-agent-fixture", version: "1" },
    });
    const tool = async (name, args) => {
      const result = await connection.rpc("tools/call", {
        name,
        arguments: args,
      });
      assert.ok(!result.isError, result.content?.[0]?.text);
      return JSON.parse(result.content[0].text);
    };
    const found = await tool("tools_search", { query: "memory" });
    assert.ok(found.modules.some((m) => m.module === "memory"));
    const loaded = await tool("tools_load", { module: "memory" });
    assert.ok(loaded.tools.some((t) => t.name === "memory_summarize"));
    const call = (name, args) =>
      tool(name === "memory_search" || name === "memory_read" ? "tools_read" : "tools_call", {
        module: "memory",
        tool: name,
        arguments: args,
      });
    let output;
    if (prompt.includes("FOLLOWUP_MEMORY_PROBE") || prompt.includes("SAME_SESSION_PROBE")) {
      // Only preferences travel automatically to another conversation.
      const memory = prompt.split("<lumo-memory-data>")[1]?.split("</lumo-memory-data>")[0] || "";
      assert.ok(memory.includes("中文"), "preference absent from provider prompt");
      const sameSession = prompt.includes("SAME_SESSION_PROBE");
      assert.equal(memory.includes("TTL"), sameSession, "unexpected scene recall scope");
      const results = await call("memory_search", { query: "Redis 缓存" });
      const scene = results.scenes.find((s) => s.summary.includes("TTL"));
      assert.ok(scene, "experience not searchable");
      const original = await call("memory_read", { id: scene.id });
      assert.equal(original.source.sessionId, "session");
      assert.ok(original.source.summary.includes("TTL"));
      output = sameSession
        ? "SAME_SESSION_RECALL_OK"
        : "MEMORY_APPLIED：按已召回的中文偏好回答；Redis 登录应刷新 TTL，移动端还需核验。SOURCE_READ_OK";
    } else {
      const stored = await call("memory_remember", {
        sourceRunId,
        type: "episodic",
        content: "项目缓存采用 Redis 保存",
        quote: "项目缓存采用 Redis 保存",
      });
      assert.equal(stored.state, "candidate");
      await call("memory_summarize", {
        sourceRunId,
        summary: "Redis 登录缓存经验：每次登录刷新 TTL；本机过期测试通过，移动端尚未验收。",
      });
      output = "CURRENT_REPLY：已验证 Redis 登录缓存；每次登录刷新 TTL，移动端尚未验收。";
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: output },
        },
      },
    });
    return { stopReason: "end_turn" };
  } finally {
    connection.close();
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.id == null) continue;
  try {
    let result = {};
    if (message.method === "initialize")
      result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
    else if (["session/new", "session/load"].includes(message.method)) {
      const sessionId = message.params.sessionId || `memory-thread-${process.pid}-${++sequence}`;
      const server = message.params.mcpServers.find((s) => s.name === "lumo_tools");
      assert.ok(server, "deferred tool gateway missing");
      sessions.set(sessionId, server);
      result = { sessionId };
    } else if (message.method === "session/prompt") result = await run(message.params);
    send({ jsonrpc: "2.0", id: message.id, result });
  } catch (error) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32603, message: String(error) },
    });
  }
}
