// Synthetic app-server peer verifies that tools injected into a real native run
// can operate the actual WKWebView. No account or model API is involved.
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
const send = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const reply = (r, result) => send({ id: r.id, result, jsonrpc: "2.0" });
const notify = (method, params) => send({ method, params, jsonrpc: "2.0" });
let config;
async function verify() {
  const source = config.mcp_servers.lumo_browser;
  assert.ok(source, "未注入浏览器 MCP");
  const denied = await fetch(source.args[1], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method: "browser_snapshot", args: {} }),
  });
  assert.equal(denied.status, 401);
  const child = spawn(source.command, source.args, {
    env: { ...process.env, ...source.env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map();
  let seq = 0;
  const reader = createInterface({ input: child.stdout });
  reader.on("line", (line) => {
    const m = JSON.parse(line);
    pending.get(m.id)?.(m.result);
    pending.delete(m.id);
  });
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => reject(Error("MCP RPC timeout " + method)), 20000);
      pending.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      child.stdin.write(JSON.stringify({ id, method, params, jsonrpc: "2.0" }) + "\n");
    });
  const call = async (name, args = {}) => {
    const r = await rpc("tools/call", { name, arguments: args });
    assert.ok(!r.isError, JSON.stringify(r));
    return JSON.parse(r.content[0].text);
  };
  try {
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "验收", version: "1" },
    });
    const tools = await rpc("tools/list");
    assert.ok(
      [
        "browser_open",
        "browser_snapshot",
        "browser_click",
        "browser_fill",
        "browser_scroll",
        "terminal_start",
        "terminal_read",
        "terminal_write",
        "terminal_list",
      ].every((name) => tools.tools.some((tool) => tool.name === name)),
    );
    await call("browser_open", { url: process.env.LUMO_QA_BROWSER_URL });
    let view;
    for (let i = 0; i < 40; i++) {
      view = await call("browser_snapshot");
      if (view.text.includes("原生浏览器验收页")) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(view.text.includes("原生浏览器验收页"));
    assert.equal(view.url, process.env.LUMO_QA_BROWSER_URL);
    assert.equal(view.horizontalOverflow, false);
    assert.deepEqual(view.errors, []);
    const input = view.elements.find((e) => e.name === "验收文本");
    assert.ok(input);
    const marker = process.env.LUMO_QA_BROWSER_MARKER || "原生输入成功";
    await call("browser_fill", { id: input.id, text: marker });
    view = await call("browser_snapshot");
    await call("browser_click", { id: view.elements.find((e) => e.name === "验证按钮").id });
    view = await call("browser_snapshot");
    assert.ok(view.text.includes("已验证：" + marker));
    await call("browser_scroll", { pixels: 600 });
    view = await call("browser_snapshot");
    assert.ok(view.scroll.y > 0);
    const old = await rpc("tools/call", { name: "browser_click", arguments: { id: "stale" } });
    assert.equal(old.isError, true);
    return "工具浏览器原生验收通过：真实打开、页面读取、文本填写、点击反馈、滚动、过期节点拒绝、未授权请求拒绝。";
  } finally {
    child.kill();
    reader.close();
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const v = JSON.parse(line);
  switch (v.method) {
    case "initialize":
      reply(v, { capabilities: {} });
      break;
    case "model/list":
      reply(v, { data: [{ model: "qa", displayName: "验收模型", isDefault: true }] });
      break;
    case "config/read":
      reply(v, { config: { model: "qa" } });
      break;
    case "account/read":
      reply(v, { account: { type: "apiKey" } });
      break;
    case "thread/start":
    case "thread/resume":
      config = v.params.config;
      reply(v, { thread: { id: "qa-browser-thread" } });
      break;
    case "turn/start":
      reply(v, { turn: { id: "qa-browser-turn" } });
      notify("turn/started", { turn: { id: "qa-browser-turn" } });
      try {
        const text = await verify();
        notify("item/agentMessage/delta", { itemId: "browser-result", delta: text });
        notify("turn/completed", { turn: { id: "qa-browser-turn", status: "completed" } });
      } catch (e) {
        notify("item/agentMessage/delta", { itemId: "browser-error", delta: String(e.stack || e) });
        notify("turn/completed", {
          turn: { id: "qa-browser-turn", status: "failed", error: { message: String(e) } },
        });
      }
      break;
    default:
      if (v.id != null) reply(v, {});
  }
}
