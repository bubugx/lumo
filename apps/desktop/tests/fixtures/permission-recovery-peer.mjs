import readline from "node:readline";

const send = (value) => console.log(JSON.stringify({ jsonrpc: "2.0", ...value }));
let promptId,
  sessionId = "cursor-fixture",
  count = 0,
  required = 0,
  turn = 0;
const pending = new Set();
function request(index) {
  const id = `mcp-${turn}-${index}`;
  pending.add(id);
  send({
    id,
    method: "session/request_permission",
    params: {
      sessionId,
      options: [
        { kind: "allow_once", optionId: "yes" },
        { kind: "reject_once", optionId: "no" },
      ],
      toolCall: {
        toolCallId: id,
        title: `fixture-doc: read ${index}`,
        kind: "other",
        status: "pending",
      },
    },
  });
}
for await (const line of readline.createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  const reply = (result) => send({ id: value.id, result });
  if (value.method === "initialize")
    reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: {} } });
  else if (value.method === "session/new" || value.method === "session/load") {
    sessionId = value.params.sessionId || sessionId;
    reply({ sessionId });
  } else if (value.method === "session/prompt") {
    promptId = value.id;
    turn++;
    count = 0;
    required = JSON.stringify(value.params.prompt).includes("MANUAL_SINGLE") ? 1 : 9;
    for (let i = 0; i < Math.min(8, required); i++) request(i);
  } else if (value.method === "session/cancel") {
    send({ id: promptId, result: { stopReason: "cancelled" } });
  } else if (value.method) {
    if (value.id !== undefined) reply({});
  } else if (pending.delete(value.id)) {
    if (value.result?.outcome?.optionId !== "yes")
      throw Error(`Unexpected permission response for ${value.id}`);
    count++;
    if (count === 8 && required === 9) request(8);
    if (count === required) {
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `PERMISSION_QA_DONE_${count}` },
          },
        },
      });
      send({ id: promptId, result: { stopReason: "end_turn" } });
    }
  } else if (value.id !== undefined) {
    throw Error(`Duplicate approval response: ${value.id}`);
  }
}
