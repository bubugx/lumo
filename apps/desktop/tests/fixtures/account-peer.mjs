#!/usr/bin/env node
// Local account-isolation peer. No network, real token, or model API.
import { createInterface } from "node:readline";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join, basename, dirname } from "node:path";
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("account-peer 1.0");
  process.exit(0);
}
const protocol = args.includes("--print") || args[0] === "auth" ? "claude" : "codex";
const directory = protocol === "claude" ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME;
if (!directory) throw Error("No account directory");
const id = basename(dirname(directory));
const auth = join(directory, "auth.fixture.json");
const account = () => {
  try {
    return JSON.parse(readFileSync(auth, "utf8")).account;
  } catch {
    if (protocol === "codex") {
      try {
        if (readFileSync(join(directory, "auth.json"), "utf8") === "external-sentinel")
          return "external";
      } catch {
        // An account with no persisted credentials can still use a model key.
      }
    }
    return null;
  }
};
const log = (kind) => {
  if (process.env.LUMO_QA_ACCOUNT_LOG)
    appendFileSync(process.env.LUMO_QA_ACCOUNT_LOG, JSON.stringify({ kind, id, directory }) + "\n");
};
if (args[0] === "login" || args[0] === "auth") {
  if (args.includes("status")) {
    log("status");
    console.log(JSON.stringify({ loggedIn: !!account() }));
    process.exit(account() ? 0 : 1);
  }
  log("login");
  if (process.env.LUMO_QA_HOLD_LOGIN === "1") {
    console.log("WAITING_FOR_AUTHORIZATION");
    for await (const line of createInterface({ input: process.stdin })) {
      if (line === "approve") break;
    }
  }
  writeFileSync(auth, JSON.stringify({ account: id }));
  console.log("LOCAL_LOGIN_COMPLETE");
  process.exit(0);
}
const send = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  if (value.type === "control_request") {
    send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: value.request_id,
        response: {
          models: [{ id: "model-" + account(), name: "模型 " + account(), isDefault: true }],
        },
      },
    });
    continue;
  }
  if (value.type === "user") {
    log("run");
    const authentication =
      account() ||
      (process.env.ANTHROPIC_API_KEY === "fixture-api-key" && "api-key") ||
      (process.env.ANTHROPIC_AUTH_TOKEN &&
        process.env.ANTHROPIC_MODEL === "fixture-custom-model" &&
        process.env.ANTHROPIC_BASE_URL?.startsWith("http://127.0.0.1:") &&
        "custom-model");
    send({ type: "system", session_id: "shared-thread" });
    send({
      type: "assistant",
      message: {
        id: "answer",
        content: [{ type: "text", text: "ACCOUNT_OUTPUT_" + authentication }],
      },
    });
    send({
      type: "result",
      session_id: "shared-thread",
      is_error: false,
      usage: { input_tokens: 100, output_tokens: 20 },
    });
    continue;
  }
  switch (value.method) {
    case "initialize":
      log("initialize");
      reply({ capabilities: {} });
      break;
    case "model/list":
      reply({
        data: [{ model: "model-" + account(), displayName: "模型 " + account(), isDefault: true }],
      });
      break;
    case "config/read":
      reply({ config: { model: "model-" + account() } });
      break;
    case "account/read":
      reply({ account: { planType: "plus" } });
      break;
    case "account/rateLimits/read":
      reply({ rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300 } } });
      break;
    case "thread/start":
    case "thread/resume":
      log(value.method);
      reply({ thread: { id: "shared-thread" } });
      break;
    case "turn/start": {
      log("run");
      reply({ turn: { id: "turn-" + id } });
      notify("turn/started", { turn: { id: "turn-" + id } });
      notify("item/agentMessage/delta", { itemId: "answer", delta: "ACCOUNT_OUTPUT_" + account() });
      notify("thread/tokenUsage/updated", {
        threadId: "shared-thread",
        tokenUsage: { total: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } },
      });
      const prompt = value.params.input.map((item) => item.text || "").join("\n");
      if (!prompt.includes("HOLD_ACCOUNT"))
        setTimeout(
          () => notify("turn/completed", { turn: { id: "turn-" + id, status: "completed" } }),
          30,
        );
      break;
    }
    default:
      if (value.id != null) reply({});
  }
}
