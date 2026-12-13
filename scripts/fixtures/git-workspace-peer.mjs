// Deterministic Codex app-server peer. All Git operations go through native MCP.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

let settings;
let id = 0;
const reply = (fields) => console.log(JSON.stringify({ jsonrpc: "2.0", ...fields }));
const module = "plugin:lumo.git-workspace";
const toolName = (name) => "lumo_git_workspace_git_" + name;
let peer, responses;

async function mcp(name, args) {
  if (!peer) {
    const server = settings.config?.mcp_servers?.lumo_tools;
    assert.ok(server, "Lumo MCP gateway was not attached to the Agent");
    peer = spawn(server.command, server.args, {
      env: { ...process.env, ...server.env },
      stdio: ["pipe", "pipe", "inherit"],
    });
    responses = createInterface({ input: peer.stdout })[Symbol.asyncIterator]();
  }
  peer.stdin.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: ++id,
      method: "tools/call",
      params: { name, arguments: args },
    }) + "\n",
  );
  const line = await responses.next();
  assert.ok(!line.done, "Lumo MCP gateway closed");
  const response = JSON.parse(line.value);
  assert.ok(response.result && !response.result.isError, line.value);
  return JSON.parse(response.result.content[0].text);
}
function tool(name, args = {}) {
  return mcp(name === "write" ? "tools_call" : "tools_read", {
    module,
    tool: toolName(name),
    arguments: args,
  });
}
async function write(operation, args) {
  const { repository: repo } = await tool("status");
  return tool("write", {
    repositoryId: repo.id,
    expectedHead: repo.head,
    expectedBranch: repo.branch,
    expectedVersion: repo.version,
    commandId: randomUUID(),
    operation,
    ...args,
  });
}

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.method === "thread/start") {
    settings = request.params;
    reply({ id: request.id, result: { thread: { id: randomUUID() } } });
  } else if (request.method === "turn/start") {
    const turn = { id: randomUUID(), status: "completed" };
    reply({ id: request.id, result: { turn } });
    try {
      if (settings.ephemeral) {
        assert.equal(settings.sandbox, "read-only");
        assert.deepEqual(settings.config.mcp_servers, {});
        const text = JSON.stringify(request.params.input);
        assert.match(text, /batchSize = 250/);
        assert.doesNotMatch(text, /Review sample documents before release/);
        reply({
          method: "item/agentMessage/delta",
          params: { itemId: "draft", delta: "Tune batch size" },
        });
        reply({ method: "turn/completed", params: { turn } });
        continue;
      }
      assert.ok(
        (await mcp("tools_search", { query: "git" })).modules.some(
          (item) => item.module === module,
        ),
      );
      const loaded = await mcp("tools_load", {
        module,
        tools: ["git_status", "git_graph", "git_write"],
      });
      assert.ok(loaded.tools.some((tool) => tool.name === toolName("write")));
      const { repository: repo } = await tool("status");
      assert.equal(repo.branch, "main");
      assert.ok(
        (await tool("graph", { limit: 5 })).commits.some((commit) => commit.parents.length === 2),
      );
      writeFileSync(join(repo.root, "agent-result.txt"), "index built and checked\n");
      await write("stage", { paths: ["agent-result.txt"] });
      await write("commit", { message: "Agent: record index verification" });
      reply({
        method: "item/agentMessage/delta",
        params: { itemId: "result", delta: "GIT_MCP_VERIFIED" },
      });
    } catch (error) {
      turn.status = "failed";
      turn.error = { message: String(error.stack || error) };
    }
    peer?.stdin.end();
    reply({ method: "turn/completed", params: { turn } });
  } else if (request.id !== undefined) {
    const result = request.method === "model/list" ? { data: [] } : { capabilities: {} };
    reply({ id: request.id, result });
  }
}
