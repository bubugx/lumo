// Controlled protocol fixture: real stdio/process lifetime, no model billing.
import { createInterface } from "node:readline";
import { appendFileSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureCurrentPrompt } from "./fixture-current-prompt.mjs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
let turn = 0,
  active,
  timer;
const log = (value) =>
  appendFileSync(
    process.env.LUMO_QA_QUEUE_LOG,
    JSON.stringify({ ...value, pid: process.pid }) + "\n",
  );
log({ kind: "spawn" });
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  switch (value.method) {
    case "initialize":
      log({ kind: "initialize" });
      if (process.env.LUMO_QA_QUEUE_INIT_DELAY)
        await new Promise((done) => setTimeout(done, Number(process.env.LUMO_QA_QUEUE_INIT_DELAY)));
      reply({ capabilities: {} });
      break;
    case "account/read":
      reply({ account: { planType: "plus" } });
      break;
    case "config/read":
      reply({ config: {} });
      break;
    case "thread/start":
    case "thread/resume":
      log({
        kind: value.method,
        threadId: value.params.threadId,
        instructions: value.params.developerInstructions,
        mcpServers: Object.keys(value.params.config?.mcp_servers || {}),
      });
      reply({ thread: { id: "native-queue-thread" } });
      break;
    case "turn/start": {
      const prompt = value.params.input.map((item) => item.text || "").join("\n");
      const task =
        [...fixtureCurrentPrompt(prompt).matchAll(/TASK_[A-Z_]+/g)].at(-1)?.[0] || "unknown";
      const firstCrash =
        task === "TASK_CRASH" &&
        !readFileSync(process.env.LUMO_QA_QUEUE_LOG, "utf8").includes('"task":"TASK_CRASH"');
      const retryFailure =
        task === "TASK_RETRY" &&
        !readFileSync(process.env.LUMO_QA_QUEUE_LOG, "utf8").includes('"task":"TASK_RETRY"');
      turn++;
      active = "turn-" + turn;
      log({ kind: "turn", task, prompt });
      reply({ turn: { id: active } });
      notify("turn/started", { turn: { id: active } });
      notify("item/agentMessage/delta", {
        itemId: "answer-" + turn,
        turnId: active,
        delta:
          "NATIVE_QUEUE_RESULT_" +
          task +
          (task === "TASK_MOBILE"
            ? "\n\n```mermaid\nflowchart TB\nA[手机会话] --> B[流程图验证]\n```"
            : ""),
      });
      if (task === "TASK_HOLD" || firstCrash) break;
      if (task === "TASK_STREAM")
        setTimeout(
          () =>
            writeFileSync(
              join(process.env.LUMO_QA_QUEUE_PROJECT, "stream.md"),
              "# live queued change\n",
            ),
          30,
        );
      timer = setTimeout(
        () => {
          if (task === "TASK_B")
            writeFileSync(
              join(process.env.LUMO_QA_QUEUE_PROJECT, "notes.md"),
              "# queued edit\n\nactual host file capture\n",
            );
          notify("turn/completed", {
            turn: {
              id: active,
              status: task === "TASK_FAIL" || retryFailure ? "failed" : "completed",
            },
          });
        },
        task === "TASK_STREAM" ? 2600 : task === "TASK_A" ? 1800 : 60,
      );
      break;
    }
    case "turn/interrupt":
      clearTimeout(timer);
      reply({});
      if (active) notify("turn/completed", { turn: { id: active, status: "cancelled" } });
      break;
    default:
      if (value.id != null) reply({});
  }
}
