// Stateful stdio peer. Each native thread owns its own transcript; returning
// that transcript makes context contamination visible to the Rust integration.
import { createInterface } from "node:readline";
import { appendFileSync, existsSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const log = (value) =>
  process.env.LUMO_DRAFT_POOL_LOG &&
  appendFileSync(
    process.env.LUMO_DRAFT_POOL_LOG,
    JSON.stringify({ ...value, pid: process.pid }) + "\n",
  );
const sessions = new Map();
let sequence = 0,
  turn = 0,
  previous = "";
const newSession = () => {
  const id = `draft-${process.pid}-${++sequence}`;
  sessions.set(id, []);
  return id;
};
const update = (sessionId, sessionUpdate, fields) =>
  notify("session/update", { sessionId, update: { sessionUpdate, ...fields } });
const stale = (id) => {
  notify("turn/started", { threadId: id, turn: { id: "stale-turn" } });
  notify("item/agentMessage/delta", {
    threadId: id,
    turnId: "stale-turn",
    itemId: "stale",
    delta: "OLD_OUTPUT",
  });
  notify("turn/completed", { threadId: id, turn: { id: "stale-turn", status: "completed" } });
  update(id, "agent_message_chunk", { content: { type: "text", text: "OLD_OUTPUT" } });
  update(id, "available_commands_update", { availableCommands: [{ name: "OLD_COMMAND" }] });
};
log({ method: "spawn" });
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  const reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  log({ method: value.method, params: value.params, response: value.method ? undefined : value });
  if (value.type === "control_request") {
    await new Promise((done) => setTimeout(done, 250));
    send({
      type: "control_response",
      response: { subtype: "success", request_id: value.request_id, response: { models: [] } },
    });
    continue;
  }
  if (value.type === "user") {
    const prompt = value.message.content.map((item) => item.text || "").join("\n");
    const id = previous || (previous = newSession());
    sessions.get(id).push(prompt);
    send({ type: "system", session_id: id });
    send({
      type: "assistant",
      message: {
        id: "reply",
        content: [
          {
            type: "text",
            text: JSON.stringify({ title: prompt, instruction: JSON.stringify(sessions.get(id)) }),
          },
        ],
      },
    });
    send({ type: "result", session_id: id, result: "ok", is_error: false });
    continue;
  }
  switch (value.method) {
    case "initialize":
      await new Promise((done) => setTimeout(done, 250));
      reply({ capabilities: {}, protocolVersion: 1, agentCapabilities: { loadSession: false } });
      break;
    case "config/read":
      reply({ config: {} });
      break;
    case "account/read":
      reply({ account: { planType: "plus" } });
      break;
    case "thread/start":
    case "session/new": {
      if (previous) stale(previous);
      const id = newSession();
      reply(
        value.method === "thread/start"
          ? {
              thread: { id },
              ...(value.params.permissions && !process.env.LUMO_TEST_IGNORE_PERMISSION_PROFILE
                ? {
                    activePermissionProfile: { id: value.params.permissions, extends: null },
                    sandbox: { type: "readOnly", networkAccess: false },
                  }
                : {}),
            }
          : { sessionId: id },
      );
      break;
    }
    case "thread/resume":
    case "session/load": {
      const id = value.params.threadId || value.params.sessionId;
      if (!sessions.has(id)) sessions.set(id, []);
      reply(value.method === "thread/resume" ? { thread: { id } } : { sessionId: id });
      break;
    }
    case "turn/start":
    case "session/prompt": {
      const codex = value.method === "turn/start";
      const id = value.params.threadId || value.params.sessionId;
      const prompt = (value.params.input || value.params.prompt)
        .map((item) => item.text || "")
        .join("\n");
      if (prompt.includes("CRASH")) process.exit(5);
      sessions.get(id).push(prompt);
      const turnId = "turn-" + ++turn;
      if (previous && previous !== id) {
        stale(previous);
        // Missing scope is also stale, and must not be interpreted as this turn.
        notify("item/agentMessage/delta", {
          turnId,
          itemId: "unscoped",
          delta: "UNSCOPED_OLD_OUTPUT",
        });
        update(undefined, "agent_message_chunk", {
          content: { type: "text", text: "UNSCOPED_OLD_OUTPUT" },
        });
      }
      previous = id;
      if (codex) {
        reply({ turn: { id: turnId } });
        notify("turn/started", { threadId: id, turn: { id: turnId } });
      }
      const gate = process.env.LUMO_TEST_DRAFT_GATE;
      while (gate && !existsSync(gate)) await new Promise((done) => setTimeout(done, 20));
      const text = JSON.stringify({ title: prompt, instruction: JSON.stringify(sessions.get(id)) });
      if (codex)
        notify("item/agentMessage/delta", { threadId: id, turnId, itemId: turnId, delta: text });
      else update(id, "agent_message_chunk", { content: { type: "text", text } });
      if (prompt.includes("HOLD")) break;
      if (codex)
        notify("turn/completed", {
          threadId: id,
          turn: { id: turnId, status: prompt.includes("FAIL") ? "failed" : "completed" },
        });
      else reply({ stopReason: prompt.includes("FAIL") ? "error" : "end_turn" });
      break;
    }
    default:
      if (value.id != null && value.method) reply({});
  }
}
