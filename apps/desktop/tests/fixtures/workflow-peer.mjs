// A local Codex app-server peer used by the workflow desktop acceptance test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const log = process.env.LUMO_QA_WORKFLOW_LOG;
process.on("uncaughtExceptionMonitor", (error) => {
  appendFileSync(log, JSON.stringify({ peerError: String(error.stack || error) }) + "\n");
});
const runner = process.argv[2];
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
const ok = (request, result) => send({ id: request.id, result });
const notify = (method, params) => send({ method, params });
let settings;
let activeTurn;

function tools(server, calls) {
  const output = spawnSync(server.command, server.args, {
    input:
      calls
        .map(([name, args], index) =>
          JSON.stringify({
            jsonrpc: "2.0",
            id: index + 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        )
        .join("\n") + "\n",
    env: { ...process.env, ...server.env },
    encoding: "utf8",
    timeout: 6000,
  });
  assert.equal(output.status, 0, output.stderr);
  const responses = output.stdout.trim().split("\n").map(JSON.parse);
  assert.equal(responses.length, calls.length, output.stdout);
  return responses.map((response) => {
    assert.ok(!response.error && !response.result.isError, output.stdout);
    return response.result.content[0].text;
  });
}

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  switch (request.method) {
    case "initialize":
      ok(request, { capabilities: {} });
      break;
    case "model/list":
      ok(request, {
        data: [{ model: runner + "-fixture-model", displayName: runner + " workflow model" }],
      });
      break;
    case "thread/start":
      settings = request.params;
      ok(request, { thread: { id: randomUUID() } });
      break;
    case "thread/resume":
      throw Error("A workflow step reused a conversation thread");
    case "turn/start": {
      const prompt = request.params.input.map((item) => item.text || "").join("\n");
      if (settings.ephemeral) {
        assert.equal(settings.sandbox, "read-only");
        assert.deepEqual(settings.config.mcp_servers, {});
        assert.match(settings.developerInstructions, /工作流编排助手/);
        const messages = JSON.parse(prompt.split("\n\n[Lumo")[0].split("\n\n用户附加的文件")[0]);
        assert.ok(messages.at(-1).content.replaceAll("\\", "").startsWith("QA_NAME_FLOW"));
        const images = request.params.input.filter((item) => item.type === "localImage");
        assert.equal(images.length, 1, "Selected image must reach the native Codex protocol");
        assert.equal(
          readFileSync(images[0].path).subarray(0, 8).toString("hex"),
          "89504e470d0a1a0a",
        );
        appendFileSync(
          log,
          JSON.stringify({
            authoring: true,
            runner,
            model: settings.model,
            images: images.length,
          }) + "\n",
        );
        activeTurn = randomUUID();
        ok(request, { turn: { id: activeTurn } });
        await new Promise((resolve) => setTimeout(resolve, 200));
        notify("item/agentMessage/delta", {
          itemId: "result",
          delta: JSON.stringify({
            question: "需要按目标环境分流吗？",
            options: ["询问目标环境", "使用默认环境"],
          }),
        });
        notify("turn/completed", { turn: { id: activeTurn, status: "completed" } });
        break;
      }
      const node = prompt.match(/当前工作流节点：(.+?)（第/)?.[1];
      const attempt = Number(prompt.match(/本节点第 (\d+) 次/)?.[1]);
      assert.ok(node && attempt, prompt);
      const mcp = settings.config?.mcp_servers || {};
      assert.ok(mcp.lumo_tools, "Lumo tool catalog was not attached");
      const search = (query) => [
        "tools_read",
        {
          module: "knowledge",
          tool: "knowledge_search",
          arguments: { query },
        },
      ];
      const [catalog, , shared, local] = tools(mcp.lumo_tools, [
        ["tools_search", { query: "knowledge" }],
        ["tools_load", { module: "knowledge", tools: ["knowledge_search"] }],
        search("sharedorbit"),
        search("nodeorbit"),
      ]);
      assert.ok(JSON.parse(catalog).modules.some((module) => module.module === "knowledge"));
      assert.match(shared, /SHARED_CONTEXT_OK/);
      let output = "最终交付通过";
      let toolReceipt;
      if (node === "撰写") {
        assert.equal(runner, "author");
        assert.match(settings.developerInstructions, /AUTHOR_ROLE/);
        assert.match(settings.developerInstructions, /AUTHOR_SKILL/);
        assert.ok(mcp.workflow_fixture);
        assert.deepEqual(tools(mcp.workflow_fixture, [["ping_fixture", {}]]), ["MCP_CONTEXT_OK"]);
        assert.match(local, /NODE_CONTEXT_OK/);
        if (attempt > 1) assert.match(prompt, /请补充来源/);
        output = attempt === 1 ? "初稿缺少来源" : "已补充来源";
      } else {
        assert.equal(runner, "reviewer");
        if (node !== "核对工具") assert.ok(!mcp.workflow_fixture);
        assert.doesNotMatch(settings.developerInstructions, /AUTHOR_SKILL/);
        assert.doesNotMatch(local, /NODE_CONTEXT_OK/);
        if (node === "审核") {
          assert.match(settings.developerInstructions, /REVIEW_ROLE/);
          assert.match(prompt, attempt === 1 ? /初稿缺少来源/ : /已补充来源/);
          output =
            attempt === 1
              ? "请补充来源\nWORKFLOW_DECISION: FAIL"
              : "来源齐全\nWORKFLOW_DECISION: PASS";
        } else if (node === "核对工具") {
          assert.ok(mcp.workflow_fixture);
          assert.match(prompt, /ping_fixture/);
          const result = tools(mcp.workflow_fixture, [["ping_fixture", {}]])[0];
          toolReceipt = {
            type: "mcpToolCall",
            id: "tool",
            server: "workflow_fixture",
            tool: "ping_fixture",
            status: "completed",
            result: { content: [{ type: "text", text: result }] },
          };
          output = "工具执行完成";
        } else if (node === "已确认的发布交接") {
          assert.match(prompt, /交付结果 仅内部团队 \/ 确认执行/);
          output = "已确认的发布交接完成";
        } else {
          assert.match(prompt, /MCP_CONTEXT_OK/);
          assert.match(prompt, /已补充来源/);
        }
      }
      appendFileSync(
        log,
        JSON.stringify({ node, attempt, runner, model: settings.model, prompt }) + "\n",
      );
      activeTurn = randomUUID();
      ok(request, { turn: { id: activeTurn } });
      if (toolReceipt) notify("item/completed", { item: toolReceipt });
      notify("item/agentMessage/delta", { itemId: "result", delta: output });
      if (!prompt.includes("暂停验收"))
        notify("turn/completed", { turn: { id: activeTurn, status: "completed" } });
      break;
    }
    case "turn/interrupt":
      ok(request, {});
      notify("turn/completed", { turn: { id: activeTurn, status: "interrupted" } });
      break;
    default:
      if (request.id != null) ok(request, {});
  }
}
