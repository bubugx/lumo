import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const update = (sessionId, sessionUpdate, body = {}) =>
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId, update: { sessionUpdate, ...body } },
  });
for await (const line of createInterface({ input: process.stdin })) {
  const v = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: v.id, result });
  switch (v.method) {
    case "initialize":
      reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
      break;
    case "session/new":
    case "session/load": {
      const id = v.params.sessionId || "history-thread";
      update(id, "agent_message_chunk", { content: { type: "text", text: "OLD_REPLAY_TEXT" } });
      update(id, "agent_thought_chunk", { content: { type: "text", text: "OLD_REPLAY_THOUGHT" } });
      update(id, "tool_call", { toolCallId: "old", title: "OLD_REPLAY_TOOL", status: "completed" });
      update(id, "plan", { entries: [{ content: "OLD_REPLAY_PLAN", status: "completed" }] });
      update(id, "available_commands_update", {
        availableCommands: [{ name: "help", description: "帮助" }],
      });
      reply({ sessionId: id });
      break;
    }
    case "session/prompt": {
      const id = v.params.sessionId;
      update("other-thread", "agent_message_chunk", {
        content: { type: "text", text: "WRONG_SESSION_TEXT" },
      });
      update(id, "agent_message_chunk", { content: { type: "text", text: "CURRENT_REPLY" } });
      update(id, "agent_message_chunk", { content: { type: "text", text: "CURRENT_REPLY" } });
      update(id, "agent_thought_chunk", { content: { type: "text", text: "CURRENT_THOUGHT" } });
      update(id, "tool_call", { toolCallId: "new", title: "CURRENT_TOOL", status: "completed" });
      reply({ stopReason: "end_turn" });
      break;
    }
    default:
      if (v.id != null) reply({});
  }
}
