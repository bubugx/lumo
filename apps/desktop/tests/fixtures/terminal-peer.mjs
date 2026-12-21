// No account/model calls: exercise the MCP capability injected into a real native run.
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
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
      const catalog = await rpc("tools/call", {
        name: "tools_search",
        arguments: { query: "office" },
      });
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
      for (const [extension, args] of [
        [
          "docx",
          {
            title: "原生办公验收",
            sections: [{ heading: "结果", text: "真实工具链创建 Word 文档" }],
          },
        ],
        ["pptx", { slides: [{ title: "协作汇总", body: "真实工具创建 PPT\n验证预览后交付" }] }],
        [
          "xlsx",
          {
            sheets: [
              {
                name: "执行结果",
                rows: [
                  ["任务", "状态"],
                  ["创建文件", "通过"],
                ],
              },
            ],
          },
        ],
      ]) {
        const created = await call("office_create", {
          path: "agent-created." + extension,
          ...args,
        });
        assert.equal(created.created, true);
        assert.equal(created.format, extension);
      }
      if (process.platform === "darwin") {
        const applications = await call("computer_apps");
        assert.ok(applications.apps.some((a) => a.bundleId.startsWith("studio.lumo")));
        if (process.env.LUMO_QA_COMPUTER === "1") {
          const snapshot = await call("computer_snapshot", { bundleId: "com.apple.TextEdit" });
          const node = snapshot.nodes.find(
            (n) => n.role === "AXTextArea" && n.value.includes("LUMO_NATIVE_COMPUTER_QA"),
          );
          assert.ok(node, "isolated QA document not found");
          await call("computer_fill", {
            id: node.id,
            text: "LUMO_NATIVE_COMPUTER_QA\n电脑工具写入中文成功。",
          });
          const verified = await call("computer_snapshot", { bundleId: "com.apple.TextEdit" });
          assert.ok(verified.nodes.some((n) => n.value.includes("电脑工具写入中文成功。")));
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
    const command = "printf LUMO_SLOT_PROOF";
    const quick = await call("terminal_start", { command });
    const waitExit = async (id) => {
      for (let i = 0; i < 100; i++) {
        const result = await call("terminal_read", { terminalId: id });
        if (!result.running) return result;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error("终端未退出");
    };
    const previous = await waitExit(quick.terminalId);
    const reused = await call("terminal_start", { command });
    assert.equal(reused.terminalId, quick.terminalId, "finished terminal slot not reused");
    const next = await waitExit(reused.terminalId);
    assert.ok(
      next.cursor > previous.cursor && next.text.includes("下一条命令"),
      "reused output cursor/history lost",
    );
    const started = await call("terminal_start", {
      command: process.env.LUMO_QA_BACKGROUND_COMMAND,
    });
    assert.ok(started.terminalId);
    assert.equal(started.terminalId, quick.terminalId);
    const duplicate = await fetch(browserSource.args[1], {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + browserSource.env.LUMO_BROWSER_CAPABILITY,
      },
      body: JSON.stringify({
        method: "terminal_start",
        args: { command: process.env.LUMO_QA_BACKGROUND_COMMAND },
        callId: sequence,
      }),
    });
    assert.equal(
      (await duplicate.json()).result.terminalId,
      started.terminalId,
      "retry launched a duplicate process",
    );
    const parallel = await call("terminal_start", { command: "sleep 0.5; printf PARALLEL_PROOF" });
    assert.notEqual(
      parallel.terminalId,
      started.terminalId,
      "live process overwritten by parallel command",
    );
    await waitExit(parallel.terminalId);
    let cursor = 0,
      result;
    for (let i = 0; i < 30; i++) {
      result = await call("terminal_read", { terminalId: started.terminalId, cursor });
      if (result.text.includes("PTY_BACKGROUND_")) break;
      cursor = result.cursor;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(result.running && result.text.includes("PTY_BACKGROUND_"));
    assert.ok((await call("terminal_list")).some((t) => t.id === started.terminalId));
    const invalid = await rpc("tools/call", {
      ...(gateway
        ? {
            name: "tools_call",
            arguments: {
              module: "terminal",
              tool: "terminal_read",
              arguments: { terminalId: "other-session" },
            },
          }
        : { name: "terminal_read", arguments: { terminalId: "other-session" } }),
    });
    assert.ok(invalid.isError);
    return "BACKGROUND_OK " + started.terminalId;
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
