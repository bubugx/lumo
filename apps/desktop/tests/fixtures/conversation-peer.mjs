// A deterministic JS Codex app-server peer. No model API or account is used.
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
import assert from "node:assert/strict";
const send = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const reply = (v, result) => send({ jsonrpc: "2.0", id: v.id, result });
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
let goal = false,
  timer,
  turn = "qa-turn";
const acp = process.argv[2] === "acp";
const finish = () => {
  if (goal)
    notify("thread/goal/updated", {
      threadId: "qa-thread",
      goal: { status: "complete", tokensUsed: 25 },
    });
  notify("turn/completed", { turn: { id: turn, status: "completed" } });
};
for await (const line of createInterface({ input: process.stdin })) {
  const v = JSON.parse(line);
  switch (v.method) {
    case "initialize":
      reply(
        v,
        acp
          ? { protocolVersion: 1, agentCapabilities: { loadSession: true } }
          : { capabilities: {} },
      );
      break;
    case "session/new":
    case "session/load":
      reply(v, {
        sessionId: "qa-acp",
        models: { availableModels: [{ modelId: "auto", name: "自动" }] },
      });
      break;
    case "session/prompt":
      notify("session/update", {
        sessionId: "qa-acp",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "ACP 原生输出" },
        },
      });
      notify("session/update", {
        sessionId: "qa-acp",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "acp-shell",
          title: "Bash",
          kind: "execute",
          status: "completed",
          rawInput: { command: "printf ACP" },
          rawOutput: "ACP 工具输出",
        },
      });
      setTimeout(() => reply(v, { stopReason: "end_turn" }), 1600);
      break;
    case "model/list":
      reply(v, {
        data: [
          {
            model: "qa-model",
            displayName: "验收模型",
            isDefault: true,
            supportedReasoningEfforts: [
              { reasoningEffort: "low" },
              { reasoningEffort: "high" },
            ],
            defaultReasoningEffort: "high",
          },
        ],
      });
      break;
    case "config/read":
      reply(v, { config: { model: "qa-model" } });
      break;
    case "account/read":
      reply(v, { account: { type: "apiKey" } });
      break;
    case "thread/start":
    case "thread/resume":
      reply(v, { thread: { id: "qa-thread" } });
      break;
    case "thread/goal/set":
      goal = true;
      reply(v, { goal: { status: "active", tokensUsed: 0 } });
      break;
    case "turn/start":
      reply(v, { turn: { id: turn } });
      notify("turn/started", { turn: { id: turn } });
      notify("item/agentMessage/delta", {
        itemId: "stream",
        delta: "引导前原生输出",
      });
      notify("item/started", {
        item: {
          id: "shell",
          type: "commandExecution",
          command: "printf 原生工具输出",
          status: "inProgress",
        },
      });
      notify("item/completed", {
        item: {
          id: "shell",
          type: "commandExecution",
          command: "printf 原生工具输出",
          aggregatedOutput: "原生工具输出\n第二行",
          status: "completed",
          exitCode: 0,
        },
      });
      if (!v.params.input.some((i) => (i.text || "").includes("仅排队"))) {
        appendFileSync("src/main.ts", "export const nativeChange = true;\n");
      }
      timer = setTimeout(finish, 1600);
      break;
    case "turn/steer":
      assert.equal(v.params.expectedTurnId, turn);
      assert.equal(v.params.threadId, "qa-thread");
      assert.ok(v.params.input.some((i) => (i.text || "").includes("引导")));
      reply(v, { turnId: turn });
      setTimeout(() => {
        notify("item/agentMessage/delta", {
          itemId: "stream",
          delta: "引导后原生输出",
        });
        clearTimeout(timer);
        timer = setTimeout(finish, 300);
      }, 120);
      break;
    default:
      if (v.id != null) reply(v, {});
  }
}
