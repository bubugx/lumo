// Deterministic ACP peer exercises the native Lumo orchestration loop.
// Assertions cover host behavior, not model planning quality.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const sessions = new Map();
let sequence = 0;
function connect(server) {
  const child = spawn(server.command, server.args, {
    stdio: ["pipe", "pipe", "inherit"],
    env: {
      ...process.env,
      ...Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
    },
  });
  let id = 0;
  const pending = new Map();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    const p = pending.get(message.id);
    if (!p) return;
    pending.delete(message.id);
    clearTimeout(p.timer);
    if (message.error) p.reject(Error(JSON.stringify(message.error)));
    else p.resolve(message.result);
  });
  child.on("exit", () => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error("MCP exited"));
    }
    pending.clear();
  });
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const key = ++id;
      const timer = setTimeout(() => {
        pending.delete(key);
        reject(Error("MCP timeout"));
      }, 45000);
      pending.set(key, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: key, method, params }) + "\n");
    });
  return { rpc, close: () => child.kill() };
}
async function run(params) {
  const prompt = params.prompt
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
  const session = sessions.get(params.sessionId);
  const connection = connect(session.server);
  try {
    await connection.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "lumo-qa", version: "1" },
    });
    const raw = (name, args) => connection.rpc("tools/call", { name, arguments: args });
    const tool = async (name, args) => {
      const result = await raw(name, args);
      assert.ok(!result.isError, result.content?.[0]?.text);
      return JSON.parse(result.content[0].text);
    };
    await tool("tools_load", {
      module: "concierge",
      tools: [
        "lumo_projects",
        "lumo_dispatch",
        "lumo_task",
        "lumo_stop",
        "lumo_state",
        "lumo_checkpoint",
        "lumo_goal",
        "lumo_history",
      ],
    });
    const read = (name, args = {}) =>
      tool("tools_read", { module: "concierge", tool: name, arguments: args });
    const call = (name, args = {}) =>
      tool("tools_call", { module: "concierge", tool: name, arguments: args });
    const current =
      prompt
        .split("\n\n[Lumo 当前工作检查点")[0]
        .split(/(?:^|\n)(?:你|Lumo): /)
        .at(-1) || prompt;
    let output;
    if (prompt.includes("LARGE_CATALOG_LUMO")) {
      const projectMention = prompt.includes("LARGE_CATALOG_LUMO_PROJECT");
      if (prompt.includes("Lumo 子任务回执")) {
        const work = await read("lumo_task");
        assert.equal(work.total, projectMention ? 1 : 2);
        for (const item of work.items) {
          const result = await read("lumo_task", { id: item.id });
          assert.equal(result.status, "succeeded", JSON.stringify(result));
          assert.ok(
            result.result.includes(
              item.agentId === "merlin-a2a" ? "QA_A2A_REPLY" : "WORKER_SUCCESS",
            ),
          );
        }
        const state = await read("lumo_state");
        await call("lumo_goal", { action: "complete", revision: state.revision });
        output = "LARGE_CATALOG_DONE";
      } else {
        const a2a = {
          requestId: "large-library-a2a",
          title: "验证指定 A2A 执行器",
          agentId: "merlin-a2a",
          instruction: "QA_LARGE_CATALOG_A2A",
          ...(projectMention ? {} : { kind: "session", workspaceIds: ["qa-project"] }),
        };
        const selected = await call("lumo_dispatch", a2a);
        assert.equal((await call("lumo_dispatch", a2a)).id, selected.id);
        assert.equal(selected.agentId, "merlin-a2a");
        if (!projectMention) {
          const local = await call("lumo_dispatch", {
            requestId: "large-library-default",
            title: "验证默认执行器",
            instruction: "WORKER_LUMO_SUCCESS large library",
            workspaceIds: ["qa-project"],
          });
          assert.equal(local.agentId, "codex");
        }
        output = "LARGE_CATALOG_WAITING";
      }
    } else if (current.startsWith("DIRECT_LUMO_SETUP")) {
      const before = await read("lumo_task");
      assert.equal(before.total, 0);
      await tool("tools_load", { module: "roles", tools: ["role_create", "role_get"] });
      const created = await tool("tools_call", {
        module: "roles",
        tool: "role_create",
        arguments: {
          id: "qa-created-directly",
          role: { name: "日常助手", identity: "处理简单管理事项", agentId: "codex", profileId: "" },
        },
      });
      assert.ok(JSON.stringify(created).includes("日常助手"));
      assert.equal((await read("lumo_task")).total, 0);
      output = "DIRECT_LUMO_OK: created a real role directly without a task or child conversation";
    } else if (prompt.includes("CONFIRM_LUMO_")) {
      if (prompt.includes("Lumo 子任务回执")) {
        const work = await read("lumo_task");
        assert.equal(work.total, 1);
        assert.equal((await read("lumo_task", { id: work.items[0].id })).status, "succeeded");
        const state = await read("lumo_state");
        await call("lumo_goal", { action: "complete", revision: state.revision });
        output = "CONFIRM_LUMO_APPROVED";
      } else {
        const result = await raw("tools_call", {
          module: "concierge",
          tool: "lumo_dispatch",
          arguments: {
            requestId: "confirm-step",
            title: "确认后执行",
            instruction: "WORKER_LUMO_SUCCESS confirmed",
          },
        });
        if (prompt.includes("CONFIRM_LUMO_DENY")) {
          assert.equal(result.isError, true, "declined dispatch was accepted");
          assert.equal((await read("lumo_task")).total, 0);
          output = "CONFIRM_LUMO_DECLINED";
        } else {
          assert.ok(!result.isError, result.content?.[0]?.text);
          output = "CONFIRM_LUMO_QUEUED";
        }
      }
    } else if (prompt.includes("FAILED_DEP_LUMO")) {
      if (prompt.includes("Lumo 子任务回执")) {
        const work = await read("lumo_task");
        assert.equal(work.total, 2);
        const results = await Promise.all(
          work.items.map((item) => read("lumo_task", { id: item.id })),
        );
        if (results.every((item) => item.status === "failed")) {
          const downstream = results.find((item) => item.title === "不应启动的下游");
          assert.ok(downstream.error?.includes("前置任务"));
          assert.equal(downstream.runId, null);
          const state = await read("lumo_state");
          await call("lumo_goal", { action: "complete", revision: state.revision });
          output = "FAILED_DEP_LUMO_OK";
        } else output = "FAILED_DEP_LUMO_WAITING";
      } else {
        const first = await call("lumo_dispatch", {
          requestId: "expected-failure",
          stepId: "expected-failure",
          title: "预期失败的前置",
          instruction: "WORKER_LUMO_FAIL",
        });
        await call("lumo_dispatch", {
          requestId: "blocked-downstream",
          stepId: "blocked-downstream",
          title: "不应启动的下游",
          instruction: "WORKER_LUMO_SUCCESS must-not-start",
          dependencies: [first.id],
        });
        output = "FAILED_DEP_LUMO_WAITING";
      }
    } else if (current.startsWith("ONEOFF_LUMO")) {
      await tool("tools_load", { module: "concierge", tools: ["lumo_roles"] });
      const roles = await read("lumo_roles");
      assert.ok(roles.roles.some((r) => r.id === "qa-reviewer" && r.agentId === "qa-worker"));
      const args = {
        kind: "session",
        requestId: "oneoff-query",
        stepId: "oneoff-query",
        roleId: "qa-reviewer",
        reason: "一次性项目分析，由现有评审角色完成",
        title: "一次性项目检查",
        instruction: "WORKER_LUMO_SUCCESS oneoff",
        workspaceIds: ["qa-project"],
      };
      const child = await call("lumo_dispatch", args);
      const replay = await call("lumo_dispatch", args);
      assert.equal(replay.id, child.id);
      assert.equal(child.kind, "session");
      assert.equal(child.agentId, "qa-worker");
      let result = await read("lumo_task", { id: child.id });
      for (let n = 0; n < 50 && !["succeeded", "failed"].includes(result.status); n++) {
        await new Promise((r) => setTimeout(r, 200));
        result = await read("lumo_task", { id: child.id, waitMs: 1000 });
      }
      assert.equal(result.status, "succeeded", JSON.stringify(result));
      assert.ok(result.result.includes("WORKER_SUCCESS"));
      assert.equal((await read("lumo_task")).total, 3);
      output = current.startsWith("ONEOFF_LUMO_REPLAY")
        ? "ONEOFF_REPLAY_OK: reused original child and receipt"
        : "ONEOFF_LUMO_OK: role-bound real conversation executed without a task card";
    } else if (current.startsWith("CURRENT_LUMO_LONG_PROBE")) {
      assert.ok(!prompt.includes("OMITTED_LUMO_MARKER"), "unbounded history reached provider");
      assert.ok(prompt.length < 80000, "provider input exceeded bounded visible context");
      const old = await read("lumo_history", { query: "OMITTED_LUMO_MARKER", limit: 1 });
      assert.equal(old.total, 1, "original history was lost");
      assert.equal(old.items[0].truncated, true);
      const tail = await read("lumo_history", {
        messageId: old.items[0].id,
        textOffset: old.items[0].nextTextOffset,
        limit: 1,
      });
      assert.ok(tail.items[0].text.length > 0);
      assert.equal(tail.items[0].truncated, false);
      const tasks = await read("lumo_task");
      assert.equal(tasks.total, 2, "task ledger missing after context renewal");
      output = "LUMO_LONG_OK: bounded context, original history and durable tasks verified";
    } else if (
      prompt.includes("[Lumo 当前工作检查点") &&
      prompt.includes("CONTINUOUS_LUMO_PARENT")
    ) {
      const state = await read("lumo_state");
      assert.equal(Object.hasOwn(state, "budget"), false);
      const count = state.steps.length;
      if (count) {
        const previous = await read("lumo_task", { id: state.steps.at(-1).taskId });
        assert.equal(previous.status, "succeeded", JSON.stringify(previous));
      }
      if (count < 22) {
        const step = "continuous-" + count;
        await call("lumo_dispatch", {
          requestId: step,
          stepId: step,
          roleId: "qa-reviewer",
          title: "持续检查 " + (count + 1),
          instruction: "WORKER_LUMO_SUCCESS " + step,
        });
        output = "CONTINUOUS_LUMO_WAITING " + (count + 1);
      } else {
        assert.equal(count, 22);
        await call("lumo_goal", { action: "complete", revision: state.revision });
        output = "CONTINUOUS_LUMO_OK: 22 real dispatches and automatic continuations";
      }
    } else if (current.startsWith("STOP_LUMO_PARENT")) {
      await call("lumo_dispatch", {
        requestId: "slow-child",
        stepId: "slow-child",
        title: "验证手动停止",
        instruction: "WORKER_LUMO_DELAY stop",
      });
      output = "STOP_LUMO_QUEUED";
    } else if (
      current.startsWith("WORKER_LUMO_SUCCESS") ||
      current.startsWith("WORKER_LUMO_FAIL") ||
      current.startsWith("WORKER_LUMO_DELAY")
    ) {
      const denied = await raw("tools_read", {
        module: "concierge",
        tool: "lumo_projects",
        arguments: {},
      });
      assert.equal(denied.isError, true, "ordinary task acquired concierge privileges");
      if (prompt.includes("WORKER_LUMO_FAIL")) throw Error("EXPECTED_WORKER_FAILURE");
      if (prompt.includes("WORKER_LUMO_DELAY")) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        await writeFile(join(session.cwd, "late-write-stop.txt"), "should have been cancelled");
      }
      await writeFile(join(session.cwd, "lumo-worker-proof.txt"), "verified native task output");
      output = "WORKER_SUCCESS: wrote lumo-worker-proof.txt and verified project assignment";
    } else if (prompt.includes("PROJECT_LUMO_ORCHESTRATE")) {
      if (prompt.includes("Lumo 子任务回执")) {
        const tasks = await read("lumo_task");
        assert.equal(tasks.total, 2);
        for (const item of tasks.items) {
          const result = await read("lumo_task", { id: item.id });
          assert.equal(result.status, "succeeded", JSON.stringify(result));
        }
        const state = await read("lumo_state");
        assert.ok(JSON.stringify(state.summary).includes("PROJECT_PINNED_COMMITMENT"));
        await call("lumo_goal", { action: "complete", revision: state.revision });
        output =
          "PROJECT_LUMO_OK: automatic continuation, dependency success and durable working checkpoint verified";
      } else {
        const before = await read("lumo_task");
        assert.equal(before.total, 0, "another session's task ledger leaked");
        const args = {
          requestId: "qa-success",
          stepId: "project-proof",
          title: "项目内管家任务",
          instruction: "WORKER_LUMO_SUCCESS",
        };
        const first = await call("lumo_dispatch", args);
        assert.deepEqual(first.workspaceIds, ["qa-project"]);
        const replay = await call("lumo_dispatch", {
          ...args,
          requestId: "changed-on-new-context",
        });
        assert.equal(first.id, replay.id);
        const second = await call("lumo_dispatch", {
          requestId: "dependent",
          stepId: "dependent-proof",
          title: "依赖产物验收",
          instruction: "WORKER_LUMO_SUCCESS dependent",
          dependencies: [first.id],
        });
        assert.notEqual(first.id, second.id);
        const queued = await read("lumo_task", { id: first.id });
        assert.equal(queued.status, "queued");
        assert.ok(queued.waiting);
        const state = await read("lumo_state");
        const history = await read("lumo_history", { query: "PROJECT_LUMO_ORCHESTRATE", limit: 1 });
        await call("lumo_checkpoint", {
          revision: state.revision,
          sourceMessageIds: [history.items[0].id],
          summary: {
            constraints: ["PROJECT_PINNED_COMMITMENT"],
            decisions: ["按依赖串行执行"],
            pending: ["等待两个子任务回执"],
            nextActions: ["子任务完成后检查产物"],
          },
        });
        output = "PROJECT_LUMO_WAITING: yielded directory to the child tasks";
      }
    } else {
      assert.ok(prompt.includes("LUMO_ORCHESTRATE"));
      const projects = await read("lumo_projects");
      assert.ok(projects.items.some((p) => p.id === "qa-project"));
      const args = {
        requestId: "qa-success",
        title: "验证项目任务",
        instruction: "WORKER_LUMO_SUCCESS",
        workspaceIds: ["qa-project"],
      };
      const first = await call("lumo_dispatch", args);
      const replay = await call("lumo_dispatch", args);
      assert.equal(first.id, replay.id, "duplicate dispatch created another task");
      let result = await read("lumo_task", { id: first.id, waitMs: 25000 });
      for (let i = 0; i < 3 && result.status !== "succeeded"; i++)
        result = await read("lumo_task", { id: first.id, waitMs: 25000 });
      assert.equal(result.status, "succeeded", JSON.stringify(result));
      assert.ok(result.result.includes("WORKER_SUCCESS"));
      const failed = await call("lumo_dispatch", {
        requestId: "qa-failed",
        title: "验证失败回执",
        instruction: "WORKER_LUMO_FAIL",
        workspaceIds: ["qa-project"],
      });
      let failure = await read("lumo_task", { id: failed.id, waitMs: 25000 });
      for (let i = 0; i < 3 && !["failed", "error"].includes(failure.status); i++)
        failure = await read("lumo_task", { id: failed.id, waitMs: 25000 });
      assert.equal(failure.status, "failed", JSON.stringify(failure));
      const retried = await call("lumo_dispatch", {
        requestId: "qa-failed",
        title: "验证失败回执",
        instruction: "WORKER_LUMO_FAIL",
        workspaceIds: ["qa-project"],
      });
      assert.equal(retried.id, failed.id);
      // The gateway replays the original write receipt; reads return current state.
      assert.equal(
        (await read("lumo_task", { id: failed.id })).status,
        "failed",
        "replayed failed task restarted",
      );
      output =
        "LUMO_NATIVE_OK: one successful task and one failed task, duplicate dispatch suppressed";
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: output } },
      },
    });
    return { stopReason: "end_turn" };
  } finally {
    connection.close();
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.id == null) continue;
  try {
    let result = {};
    if (message.method === "initialize")
      result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
    else if (["session/new", "session/load"].includes(message.method)) {
      const sessionId = message.params.sessionId || `memory-thread-${process.pid}-${++sequence}`;
      const server = message.params.mcpServers.find((s) => s.name === "lumo_tools");
      assert.ok(server, "deferred tool gateway missing");
      sessions.set(sessionId, { server, cwd: message.params.cwd });
      result = { sessionId };
    } else if (message.method === "session/prompt") result = await run(message.params);
    send({ jsonrpc: "2.0", id: message.id, result });
  } catch (error) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32603, message: String(error) },
    });
  }
}
