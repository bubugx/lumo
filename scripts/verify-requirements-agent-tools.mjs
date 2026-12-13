import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { homedir } from "node:os";
import assert from "node:assert/strict";
const native = JSON.parse(await readFile("work/deploy/requirements-native/result.json", "utf8"));
const root = resolve(homedir(), ".lumo/instances", native.identifier);
const child = spawn(
  resolve(process.env.LUMO_QA_BINARY || "apps/desktop/src-tauri/target/debug/lumo"),
  ["--tools-mcp"],
  {
    env: {
      ...process.env,
      LUMO_TOOL_SOURCES: JSON.stringify([
        { name: "lumo_plugins", args: ["--plugin-mcp", root, "qa"] },
      ]),
    },
    stdio: ["pipe", "pipe", "pipe"],
  },
);
const requests = new Map();
let seq = 0;
createInterface({ input: child.stdout }).on("line", (l) => {
  if (!l.startsWith("{")) return;
  const r = JSON.parse(l),
    p = requests.get(r.id);
  if (p) {
    requests.delete(r.id);
    void (r.error ? p.reject(Error(r.error.message)) : p.resolve(r.result));
  }
});
child.stderr.on("data", () => {});
child.on("exit", (c) => {
  for (const p of requests.values()) p.reject(Error("MCP exited " + c));
});
const rpc = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    requests.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
const call = async (name, args) => {
  const r = await rpc("tools/call", { name, arguments: args });
  if (r.isError) throw Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
};
try {
  assert.equal((await rpc("tools/list")).tools.length, 3);
  const catalog = await call("tools_search", { query: "requirements" });
  const module = catalog.modules.find((m) => m.module === "plugin:lumo.requirements");
  assert.ok(module);
  assert.equal(module.availableTools.length, 10);
  await call("tools_load", {
    module: module.module,
    tools: [
      "requirements_create",
      "requirements_get",
      "requirements_comment",
      "requirements_status",
    ],
  });
  const args = {
    title: "产品角色工具目录验收",
    text: "验收：通过按需工具完整管理。",
    role: "产品经理",
    commandId: crypto.randomUUID(),
  };
  const invoke = (tool, arguments_) =>
    call("tools_call", {
      module: module.module,
      tool: "lumo_requirements_" + tool,
      arguments: arguments_,
    });
  let d = await invoke("requirements_create", args);
  const again = await invoke("requirements_create", args);
  assert.equal(d.id, again.id);
  d = await invoke("requirements_comment", {
    id: d.id,
    expectedRevision: d.revision,
    body: "已核对真实产出与验收结果",
    kind: "testing",
    role: "测试工程师",
    artifact: "test-result.json",
    commandId: crypto.randomUUID(),
  });
  d = await invoke("requirements_status", {
    id: d.id,
    expectedRevision: d.revision,
    status: "ready",
    note: "需求细节已复核",
    commandId: crypto.randomUUID(),
  });
  const read = await invoke("requirements_get", { id: d.id });
  assert.equal(read.comments[0].actor.role, "测试工程师");
  assert.equal(read.status, "ready");
  const report = {
    passed: true,
    transport: "Actual Lumo executable --tools-mcp",
    entryTools: 3,
    discoveredRequirementTools: module.availableTools.length,
    createdRequirement: d.id,
    revision: read.revision,
    duplicateCreate: "same id",
    roleActivity: "产品经理 → 测试工程师",
    onDemandContext: true,
  };
  await writeFile("work/deploy/requirements-agent-tools.json", JSON.stringify(report, null, 2));
  console.log(report);
} finally {
  child.stdin.end();
}
