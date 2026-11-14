import { createInterface } from "node:readline";
const protocol = process.argv[2];
let promptId;
const send = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const reply = (v, result) => send({ jsonrpc: "2.0", id: v.id, result });
function output() {
  if (protocol === "codex") {
    notify("item/agentMessage/delta", { itemId: "answer", delta: "已完成" });
    notify("item/completed", {
      item: { id: "answer", type: "agentMessage", text: "已完成" },
    });
    notify("thread/tokenUsage/updated", {
      threadId: "codex1",
      tokenUsage: {
        total: {
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
          cachedInputTokens: 80,
        },
      },
    });
    notify("turn/completed", { turn: { id: "t", status: "completed" } });
  } else if (protocol === "claude") {
    send({
      type: "assistant",
      message: { id: "m", content: [{ type: "text", text: "已完成" }] },
    });
    send({
      type: "result",
      is_error: false,
      result: "已完成",
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 20,
      },
      total_cost_usd: 0.02,
    });
  } else if (protocol === "zcode") {
    notify("session/event", {
      sessionId: "zcode1",
      type: "model.streaming",
      payload: {
        kind: "text_delta",
        assistantMessageId: "answer",
        delta: "已完成",
      },
    });
    notify("state.updated", {
      sessionId: "zcode1",
      reason: "prompt_completed",
    });
    return;
  } else {
    notify("session/update", {
      sessionId: "acp1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "已完成" },
      },
    });
    notify("session/update", {
      sessionId: "acp1",
      update: { sessionUpdate: "usage_update", used: 200, size: 1000 },
    });
    send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
  }
  process.exitCode = 0;
  setTimeout(() => process.exit(), 30);
}
for await (const line of createInterface({ input: process.stdin })) {
  const v = JSON.parse(line);
  switch (v.method) {
    case "initialize":
      reply(v, {
        protocolVersion: 1,
        authMethods: [],
        agentCapabilities: { loadSession: true },
      });
      break;
    case "config/read":
      reply(v, { config: {} });
      break;
    case "account/read":
      reply(v, { account: { type: "apiKey" } });
      break;
    case "thread/start":
    case "thread/resume":
      reply(v, { thread: { id: "codex1" } });
      break;
    case "session/create":
    case "session/resume":
      reply(v, {
        protocol: { name: "ZCode Protocol", version: 1 },
        session: { sessionId: "zcode1" },
        messages: [],
      });
      break;
    case "session/subscribe":
      reply(v, {});
      break;
    case "session/read":
      reply(v, {
        messages: [
          {
            info: { messageId: "answer", role: "assistant" },
            parts: [{ type: "text", text: "已完成" }],
          },
        ],
      });
      setTimeout(() => process.exit(), 30);
      break;
    case "session/new":
    case "session/load":
      reply(v, {
        sessionId: "acp1",
        models: {
          availableModels: [{ modelId: "fixture-model", name: "测试模型" }],
        },
      });
      break;
    case "session/set_model":
      reply(v, {});
      break;
    case "turn/start":
      reply(v, { turn: { id: "t" } });
      output();
      break;
    case "session/send":
      reply(v, {});
      output();
      break;
    case "session/prompt":
      promptId = v.id;
      output();
      break;
    default:
      if (v.type === "control_request")
        send({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: v.request_id,
            response: {},
          },
        });
      else if (v.type === "user") {
        send({ type: "system", session_id: "claude1" });
        output();
      }
  }
}
