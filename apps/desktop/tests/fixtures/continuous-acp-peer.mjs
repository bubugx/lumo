import { createInterface } from "node:readline";
import { readFileSync, appendFileSync } from "node:fs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const file = process.env.LUMO_QA_CONTINUOUS_LOG;
if (!file) throw Error("Continuous ACP fixture requires an isolated log");
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  const reply = (result) => send({ jsonrpc: "2.0", id: request.id, result });
  if (request.method === "initialize")
    reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  else if (["session/new", "session/load"].includes(request.method))
    reply({
      sessionId: request.params?.sessionId || "continuous-" + process.pid,
      models: { availableModels: [{ modelId: "auto", name: "自动" }] },
    });
  else if (request.method === "session/prompt") {
    const prompt = (request.params.prompt || []).map((block) => block.text || "").join("\n");
    const key = [...prompt.matchAll(/ACP_(?:GOAL|LOOP)_[a-z0-9-]+/gi)].at(-1)?.[0];
    let prior = [];
    try {
      prior = readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const turn = prior.filter((row) => row.key === key).length + 1;
    appendFileSync(file, JSON.stringify({ key, turn, pid: process.pid }) + "\n");
    const text = `连续执行第 ${turn} 轮\n<lumo-goal>${turn >= 2 ? "complete" : "continue"}</lumo-goal>`;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: request.params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      },
    });
    reply({ stopReason: "end_turn" });
  } else if (request.id !== undefined) reply({});
}
