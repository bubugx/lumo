// Persistent local CLI peer. The startup delay makes repeated initialization
// observable; no upstream API, real credential, or model consumption occurs.
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const claude = process.argv.includes("--print");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const log = (kind) => {
  if (process.env.LUMO_QA_CONNECTION_LOG)
    appendFileSync(
      process.env.LUMO_QA_CONNECTION_LOG,
      JSON.stringify({ kind, pid: process.pid }) + "\n",
    );
};
log("spawn");
let config,
  turn = 0;
async function bridgeCheck() {
  const source = config?.mcp_servers?.lumo_browser;
  if (!source) return;
  const response = await fetch(source.args[1], {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + source.env.LUMO_BROWSER_CAPABILITY,
    },
    body: JSON.stringify({ method: "terminal_list", args: {} }),
  });
  if (!response.ok) throw Error("Bridge rejected current run " + response.status);
  const body = await response.json();
  if (body.error) throw Error(body.error);
}
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  if (value.type === "control_request") {
    log("initialize");
    await new Promise((resolve) => setTimeout(resolve, 250));
    send({
      type: "control_response",
      response: { subtype: "success", request_id: value.request_id, response: { models: [] } },
    });
    continue;
  }
  if (value.type === "user") {
    const prompt = value.message.content.map((item) => item.text || "").join("\n");
    turn++;
    log("turn");
    if (prompt.includes("LUMO_QA_CLAUDE_CHILD")) {
      const child = {
        type: "system",
        subtype: "task_started",
        task_type: "local_agent",
        task_id: "review-task",
        tool_use_id: "delegate",
      };
      send({ ...child, session_id: "unrelated-thread" });
      send({ ...child, session_id: "persistent-thread" });
      const note = { type: "text", text: "Child reviewed the source" };
      const tool = { type: "tool_use", name: "Read", id: "read-child-source" };
      for (const block of [note, tool, tool]) {
        send({
          type: "assistant",
          parent_tool_use_id: "delegate",
          message: { id: "child-snapshot", content: [block] },
        });
      }
    }
    send({ type: "system", session_id: "persistent-thread" });
    send({
      type: "assistant",
      message: { id: "answer-" + turn, content: [{ type: "text", text: "POOL_OUTPUT_" + turn }] },
    });
    if (prompt.includes("HOLD")) continue;
    send({
      type: "result",
      session_id: "persistent-thread",
      is_error: prompt.includes("FAIL"),
      result: prompt.includes("FAIL") ? "fixture failure" : "ok",
      usage: { input_tokens: 10, output_tokens: 5 },
    });
    continue;
  }
  switch (value.method) {
    case "initialize":
      log("initialize");
      await new Promise((resolve) => setTimeout(resolve, 250));
      reply({ capabilities: {} });
      break;
    case "config/read":
      reply({ config: {} });
      break;
    case "account/read":
      reply({ account: { planType: "plus" } });
      break;
    case "thread/start":
    case "thread/resume":
      config = value.params.config;
      log(value.method);
      reply({ thread: { id: "persistent-thread" } });
      break;
    case "turn/start": {
      const prompt = value.params.input.map((item) => item.text || "").join("\n");
      if (/(^|\s)CRASH(\s|$)/.test(prompt)) process.exit(5);
      turn++;
      log("turn");
      reply({ turn: { id: "turn-" + turn } });
      notify("turn/started", { turn: { id: "turn-" + turn } });
      try {
        await bridgeCheck();
        notify("item/agentMessage/delta", {
          itemId: "answer-" + turn,
          turnId: "turn-" + turn,
          delta: "POOL_OUTPUT_" + turn,
        });
        if (prompt.includes("HOLD")) break;
        notify("turn/completed", {
          turn: { id: "turn-" + turn, status: prompt.includes("FAIL") ? "failed" : "completed" },
        });
        const source = config?.mcp_servers?.lumo_browser;
        if (source)
          setTimeout(async () => {
            const response = await fetch(source.args[1], {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: "Bearer " + source.env.LUMO_BROWSER_CAPABILITY,
              },
              body: JSON.stringify({ method: "terminal_list", args: {} }),
            }).catch(() => null);
            if (process.env.LUMO_QA_CONNECTION_LOG)
              appendFileSync(
                process.env.LUMO_QA_CONNECTION_LOG,
                JSON.stringify({
                  kind: "idle-capability",
                  status: response?.status,
                  pid: process.pid,
                }) + "\n",
              );
          }, 100);
      } catch (error) {
        notify("turn/completed", {
          turn: { id: "turn-" + turn, status: "failed", error: { message: String(error) } },
        });
      }
      break;
    }
    default:
      if (value.id != null) reply({});
  }
}
