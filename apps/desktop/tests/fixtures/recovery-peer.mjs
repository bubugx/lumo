// Deterministic protocol peer: actual child process, no account/model API.
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
if (process.argv.includes("--version")) {
  console.log("recovery-fixture 1.0");
  process.exit(0);
}
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  switch (value.method) {
    case "initialize":
      reply({ capabilities: {} });
      break;
    case "thread/start":
    case "thread/resume":
      reply({ thread: { id: "recovery-thread" } });
      break;
    case "turn/start": {
      const prompt = value.params.input.map((item) => item.text || "").join("\n");
      const halted = prompt.includes("HALT_NOW");
      appendFileSync(process.env.LUMO_QA_RUN_LOG, JSON.stringify({ halted }) + "\n");
      reply({ turn: { id: "recovery-turn" } });
      notify("turn/started", { turn: { id: "recovery-turn" } });
      notify("item/agentMessage/delta", {
        itemId: "answer",
        delta: halted ? "RECOVERY_PENDING" : "RECOVERY_COMPLETE",
      });
      notify("thread/tokenUsage/updated", {
        threadId: "recovery-thread",
        tokenUsage: { total: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } },
      });
      if (!halted)
        setTimeout(
          () => notify("turn/completed", { turn: { id: "recovery-turn", status: "completed" } }),
          250,
        );
      break;
    }
    default:
      if (value.id != null) reply({});
  }
}
