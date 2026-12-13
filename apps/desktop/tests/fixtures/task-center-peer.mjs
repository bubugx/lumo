// Exercise the actual MCP gateway and run-bound proposal tool before forwarding
// the controlled CLI turn; no model account or HTTP tool response is mocked.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
const peer = spawn(process.execPath, [fileURLToPath(new URL("queue-peer.mjs", import.meta.url))], {
  env: process.env,
  stdio: ["pipe", "pipe", "inherit"],
});
peer.stdout.pipe(process.stdout);
peer.on("exit", (code) => process.exit(code || 0));
let tools;
async function propose() {
  if (!tools?.command) throw Error("No production tool gateway");
  const gateway = spawn(tools.command, tools.args || [], {
    env: { ...process.env, ...tools.env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map();
  let sequence = 0;
  const lines = createInterface({ input: gateway.stdout });
  lines.on("line", (line) => {
    const response = JSON.parse(line),
      waiter = pending.get(response.id);
    if (waiter) {
      pending.delete(response.id);
      if (response.error || response.result?.isError)
        waiter.reject(Error(JSON.stringify(response)));
      else waiter.resolve(response.result);
    }
  });
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => reject(Error("MCP timeout")), 15000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      gateway.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  try {
    await call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "task-center-qa", version: "1" },
    });
    await call("tools/call", { name: "tools_search", arguments: { query: "task_inbox" } });
    await call("tools/call", {
      name: "tools_load",
      arguments: { module: "task_inbox", tools: ["task_inbox_propose"] },
    });
    await call("tools/call", {
      name: "tools_call",
      arguments: {
        module: "task_inbox",
        tool: "task_inbox_propose",
        arguments: {
          requestId: "scheduled-finding",
          title: "定时检查真实工具提案",
          instruction: "TASK_FOLLOWUP",
          evidence: "由真实定时检查运行中的 MCP 工具提交",
          projectRequired: true,
        },
      },
    });
  } finally {
    gateway.kill();
    lines.close();
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  if (value.method === "thread/start" || value.method === "thread/resume")
    tools = value.params?.config?.mcp_servers?.lumo_tools;
  if (
    value.method === "turn/start" &&
    value.params.input.some((x) => x.text?.includes("TASK_PROPOSAL"))
  ) {
    try {
      if (!value.params.input.some((x) => x.text?.includes("本计划的输出目标是任务收件箱")))
        throw Error("Schedule output target did not add the proposal contract");
      await propose();
    } catch (e) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: value.id,
          error: { code: -32603, message: String(e) },
        }) + "\n",
      );
      continue;
    }
  }
  peer.stdin.write(line + "\n");
}
peer.kill();
