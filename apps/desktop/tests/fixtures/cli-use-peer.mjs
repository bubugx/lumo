#!/usr/bin/env node
// Controlled child for native installation/query/login concurrency tests.
// No network, actual provider login, model turn or real account is used.
import { createInterface } from "node:readline";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const root = process.env.LUMO_QA_CLI_USE_ROOT;
if (!root) throw Error("Explicit QA directory required");
const record = (kind) =>
  appendFileSync(join(root, "probe.jsonl"), JSON.stringify({ kind, pid: process.pid }) + "\n");
const reply = (id, result) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
if (process.argv.includes("models")) {
  record("cursor");
  while (existsSync(join(root, "probe-hold"))) await new Promise((done) => setTimeout(done, 20));
  console.log("qa-cursor-model - 验收模型 (default)");
  process.exit(0);
}
const lines = createInterface({ input: process.stdin });
if (process.argv.includes("login")) {
  record("login");
  console.log("LOCAL_LOGIN_PENDING");
  for await (const line of lines) if (line.trim() === "done") break;
  console.log("LOCAL_LOGIN_COMPLETE");
  process.exit(0);
}
for await (const line of lines) {
  const value = JSON.parse(line);
  if (value.id == null) continue;
  if (["model/list", "account/rateLimits/read"].includes(value.method)) {
    record(value.method === "model/list" ? "models" : "quota");
    while (!process.env.LUMO_QA_CLI_USE_NO_HOLD && existsSync(join(root, "probe-hold"))) {
      await new Promise((done) => setTimeout(done, 20));
    }
  }
  switch (value.method) {
    case "initialize":
      reply(value.id, { capabilities: {} });
      break;
    case "model/list":
      reply(value.id, { data: [{ model: "qa-model", displayName: "验收模型", isDefault: true }] });
      break;
    case "config/read":
      reply(value.id, { config: { model: "qa-model" } });
      break;
    case "account/read":
      reply(value.id, { account: { planType: "plus" } });
      break;
    case "account/rateLimits/read":
      reply(value.id, { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300 } } });
      break;
    default:
      reply(value.id, {});
  }
}
