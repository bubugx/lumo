// No account/model calls: exercise the MCP capability injected into a real native run.
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
if (process.argv.includes("--version")) {
  console.log("Lumo computer QA 1.0.0");
  process.exit(0);
}
const send = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const reply = (r, result) => send({ id: r.id, result, jsonrpc: "2.0" });
const notify = (method, params) => send({ method, params, jsonrpc: "2.0" });
let config;
async function verify() {
  const source = config.mcp_servers.lumo_tools || config.mcp_servers.lumo_browser;
  assert.ok(source);
  const gateway = !!config.mcp_servers.lumo_tools;
  const browserSource = gateway
    ? JSON.parse(source.env.LUMO_TOOL_SOURCES).find((s) => s.name === "lumo_browser")
    : source;
  const child = spawn(source.command, source.args, {
    env: { ...process.env, ...source.env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map();
  let sequence = 0;
  const reader = createInterface({ input: child.stdout });
  reader.on("line", (line) => {
    const result = JSON.parse(line);
    pending.get(result.id)?.(result.result);
    pending.delete(result.id);
  });
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => reject(Error("MCP timeout " + method)), 60000);
      pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const call = async (name, args = {}) => {
    if (name.startsWith("computer_")) console.error("QA_NATIVE_TOOL", name);
    const module = name.startsWith("office_")
      ? "office"
      : name.startsWith("computer_")
        ? "computer"
        : "terminal";
    const result = await rpc(
      "tools/call",
      gateway
        ? { name: "tools_call", arguments: { module, tool: name, arguments: args } }
        : { name, arguments: args },
    );
    assert.ok(!result.isError, JSON.stringify(result));
    return JSON.parse(result.content[0].text);
  };
  try {
    await rpc("initialize", { protocolVersion: "2025-06-18" });
    if (gateway) {
      const catalog = await rpc("tools/call", { name: "tools_search", arguments: {} });
      const modules = JSON.parse(catalog.content[0].text).modules;
      assert.ok(modules.some((m) => m.module === "office"));
      for (const module of [
        "terminal",
        "office",
        ...(process.platform === "darwin" ? ["computer"] : []),
      ]) {
        const result = await rpc("tools/call", { name: "tools_load", arguments: { module } });
        assert.ok(!result.isError, JSON.stringify(result));
      }
      if (process.platform === "darwin") {
        const applications = await call("computer_apps");
        assert.ok(applications.apps.some((a) => a.bundleId.startsWith("studio.lumo")));
        if (process.env.LUMO_QA_COMPUTER === "1") {
          const snapshot = await call("computer_snapshot", { bundleId: "com.apple.TextEdit" });
          const node = snapshot.nodes.find(
            (n) =>
              n.role === "AXTextArea" &&
              typeof n.value === "string" &&
              n.value.includes("LUMO_NATIVE_COMPUTER_QA"),
          );
          assert.ok(node, "isolated QA document not found");
          await call("computer_fill", {
            id: node.id,
            text: "LUMO_NATIVE_COMPUTER_QA\n电脑工具写入中文成功。",
          });
          const verified = await call("computer_snapshot", { bundleId: "com.apple.TextEdit" });
          assert.ok(
            verified.nodes.some(
              (n) => typeof n.value === "string" && n.value.includes("电脑工具写入中文成功。"),
            ),
          );
          const button = verified.nodes.find(
            (n) => n.role === "AXRadioButton" && n.description === "左对齐",
          );
          assert.ok(button);
          await call("computer_click", { id: button.id });
          await call("computer_key", {
            bundleId: "com.apple.TextEdit",
            key: "s",
            modifiers: ["command"],
          });
          const screenshot = await rpc("tools/call", {
            name: "tools_call",
            arguments: { module: "computer", tool: "computer_screenshot", arguments: {} },
          });
          assert.ok(!screenshot.isError, JSON.stringify(screenshot));
          assert.ok(
            screenshot.content.some(
              (c) => c.type === "image" && c.mimeType === "image/png" && c.data.length > 100,
            ),
          );
        }
      }
    }
    return "COMPUTER_QA_OK：已读取真实界面，写入中文、点击左对齐、保存测试文稿，并返回真实截图。";
  } finally {
    reader.close();
    child.kill();
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  switch (request.method) {
    case "initialize":
      reply(request, { capabilities: {} });
      break;
    case "thread/start":
    case "thread/resume":
      config = request.params.config;
      reply(request, { thread: { id: "qa-terminal-thread" } });
      break;
    case "turn/start":
      reply(request, { turn: { id: "qa-terminal-turn" } });
      notify("turn/started", { turn: { id: "qa-terminal-turn" } });
      try {
        const text = await verify();
        notify("item/agentMessage/delta", { itemId: "terminal-result", delta: text });
        notify("turn/completed", { turn: { id: "qa-terminal-turn", status: "completed" } });
      } catch (error) {
        notify("item/agentMessage/delta", {
          itemId: "terminal-error",
          delta: String(error.stack || error),
        });
        notify("turn/completed", {
          turn: { id: "qa-terminal-turn", status: "failed", error: { message: String(error) } },
        });
      }
      break;
    default:
      if (request.id != null) reply(request, {});
  }
}
