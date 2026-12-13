// Local protocol peers for native-context admission, with no model or account.
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const thread = process.env.LUMO_QA_NATIVE_THREAD || "native-context-thread";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  if (process.env.LUMO_QA_NATIVE_WIRE_LOG)
    appendFileSync(process.env.LUMO_QA_NATIVE_WIRE_LOG, JSON.stringify(value) + "\n");
  if (value.type === "control_request") {
    send({
      type: "control_response",
      response: { subtype: "success", request_id: value.request_id, response: { models: [] } },
    });
    continue;
  }
  if (value.type === "user") {
    send({ type: "system", session_id: thread });
    send({
      type: "assistant",
      message: { id: "answer", content: [{ type: "text", text: "CONTEXT_OK" }] },
    });
    send({ type: "result", is_error: false, result: "ok" });
    continue;
  }
  switch (value.method) {
    case "initialize":
      reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
      break;
    case "config/read":
      reply({ config: {} });
      break;
    case "account/read":
      reply({ account: { planType: "plus" } });
      break;
    case "thread/start":
    case "thread/resume":
      reply({ thread: { id: thread } });
      break;
    case "turn/start":
      reply({ turn: { id: "turn" } });
      notify("turn/started", { threadId: thread, turn: { id: "turn" } });
      notify("item/agentMessage/delta", { itemId: "answer", delta: "CONTEXT_OK" });
      notify("turn/completed", { threadId: thread, turn: { id: "turn", status: "completed" } });
      break;
    case "session/new":
    case "session/load":
      reply({ sessionId: thread });
      break;
    case "session/prompt":
      notify("session/update", {
        sessionId: thread,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "CONTEXT_OK" },
        },
      });
      reply({ stopReason: "end_turn" });
      break;
    case "session/create":
    case "session/resume":
      reply({
        protocol: { name: "ZCode Protocol", version: 1 },
        session: { sessionId: thread },
        messages: [],
      });
      break;
    case "session/subscribe":
      reply({});
      break;
    case "session/send":
      reply({});
      notify("state.updated", { sessionId: thread, reason: "prompt_completed" });
      break;
    case "session/read":
      reply({
        projection: {},
        messages: [
          {
            info: { messageId: "answer", role: "assistant" },
            parts: [{ type: "text", text: "CONTEXT_OK" }],
          },
        ],
      });
      break;
  }
}
