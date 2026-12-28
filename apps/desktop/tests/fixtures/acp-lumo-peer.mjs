// Deterministic ACP peer exercises the native Lumo orchestration loop.
// Assertions cover host behavior, not model planning quality.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { verifyPersonalTools } from "./personal-tools-peer.mjs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const sessions = new Map();
const clientRequests = new Map();
let sequence = 0;
function requestClient(method, params) {
  return new Promise((resolve, reject) => {
    const id = `qa-client-${++sequence}`;
    const timer = setTimeout(() => {
      clientRequests.delete(id);
      reject(Error(`Client request timed out: ${method}`));
    }, 45000);
    clientRequests.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) reject(Error(JSON.stringify(message.error)));
      else resolve(message.result);
    });
    send({ jsonrpc: "2.0", id, method, params });
  });
}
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
  if (!session.server) {
    assert.ok(prompt.includes("验收来源正文"), "draft did not read the source");
    assert.ok(!prompt.includes("NEVER_RETURN_PRIVATE_BLOCK"), "private content leaked into draft");
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: JSON.stringify({ title: "验收来源任务", instruction: "回归校验任务草稿" }),
          },
        },
      },
    });
    return { stopReason: "end_turn" };
  }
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
      assert.ok(result.content?.[0]?.text, `Missing MCP result for ${args.tool || name}`);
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
    // Recalled turns can contain earlier fixture commands. The current command comes last.
    const memoryCommand = [...prompt.matchAll(/SERVER_MEMORY_(SAVE|RECALL)_QA/g)].at(-1)?.[1];
    let output;
    assert.doesNotMatch(prompt, /PLUGIN_PUSH_MUST_NOT_RUN/);
    if (prompt.includes("SERVER_SCHEDULE_INBOX_QA")) {
      assert.match(prompt, /本计划的输出目标是任务收件箱/);
      await tool("tools_load", { module: "task_inbox", tools: ["task_inbox_propose"] });
      const proposal = {
        requestId: "server-scheduled-proposal",
        title: "Scheduled verification follow-up",
        instruction: "Inspect the example project",
        evidence: "The scheduled fixture found work.",
      };
      const denied = await raw("tools_call", {
        module: "task_inbox",
        tool: "task_inbox_propose",
        arguments: { ...proposal, stage: "done" },
      });
      assert.equal(denied.isError, true);
      const send = () =>
        tool("tools_call", {
          module: "task_inbox",
          tool: "task_inbox_propose",
          arguments: proposal,
        });
      assert.equal((await send()).id, (await send()).id);
      output = "SERVER_SCHEDULE_INBOX_OK";
    } else if (prompt.includes("SERVER_MANAGEMENT_QA")) {
      const use = (module, name, args = {}, write = false) =>
        tool(write ? "tools_call" : "tools_read", { module, tool: name, arguments: args });
      const expectDenied = async (module, name, args, write = false) => {
        const denied = await raw(write ? "tools_call" : "tools_read", {
          module,
          tool: name,
          arguments: args,
        });
        assert.equal(denied.isError, true);
      };
      await tool("tools_load", { module: "schedules" });
      const draft = {
        requestId: "server-tool-plan",
        name: "Managed on Server",
        prompt: "Check status",
        frequency: "interval",
        intervalMinutes: 300,
      };
      const plan = await use("schedules", "schedule_create", draft, true);
      assert.equal(plan.permissionMode, "ask");
      assert.equal((await use("schedules", "schedule_create", draft, true)).id, plan.id);
      await expectDenied("schedules", "schedule_create", { ...draft, prompt: "Changed" }, true);
      assert.ok((await use("schedules", "schedule_list")).items.some(({ id }) => id === plan.id));
      const change = { id: plan.id, revision: plan.revision, patch: { name: "Edited on Server" } };
      const changed = await use("schedules", "schedule_update", change, true);
      await expectDenied("schedules", "schedule_update", change, true);
      const paused = await use(
        "schedules",
        "schedule_update",
        { id: changed.id, revision: changed.revision, enabled: false },
        true,
      );
      assert.equal((await use("schedules", "schedule_get", { id: paused.id })).enabled, false);

      await tool("tools_load", { module: "resources" });
      const resource = await use(
        "resources",
        "resource_create",
        {
          scope: "project",
          kind: "rule",
          name: "Server management QA",
          content: "scenario initial",
        },
        true,
      );
      const readRule = () =>
        use("resources", "resource_get", { scope: "project", path: resource.path });
      assert.equal((await readRule()).content, "scenario initial");
      await expectDenied("resources", "resource_get", {
        scope: "project",
        path: "../../workspace.json",
      });
      const edit = {
        scope: "project",
        path: resource.path,
        revision: resource.revision,
        content: "scenario updated",
      };
      const revised = await use("resources", "resource_update", edit, true);
      await expectDenied("resources", "resource_update", edit, true);
      assert.equal((await readRule()).content, "scenario updated");
      assert.equal(
        (
          await use(
            "resources",
            "resource_delete",
            {
              scope: "project",
              path: resource.path,
              revision: revised.revision,
            },
            true,
          )
        ).deleted,
        true,
      );
      await expectDenied("resources", "resource_get", { scope: "project", path: resource.path });

      const module = "plugin:lumo.requirements";
      await tool("tools_load", { module });
      const requirement = await use(
        module,
        "lumo_requirements_requirements_create",
        { title: "Native Server requirements QA", commandId: "server-requirement-create" },
        true,
      );
      const details = await use(module, "lumo_requirements_requirements_get", {
        id: requirement.id,
      });
      assert.equal(details.title, "Native Server requirements QA");
      await tool("tools_load", { module: "plugin:lumo.git-workspace" });
      const git = await use("plugin:lumo.git-workspace", "lumo_git_workspace_context", {
        refresh: true,
      });
      assert.ok(git.sessionId);
      assert.ok(git.repository?.root, JSON.stringify(git));
      assert.equal(git.canWrite, false);
      await tool("tools_load", { module: "plugin:lumo.deploy" });
      const deployment = await use("plugin:lumo.deploy", "lumo_deploy_context");
      assert.deepEqual(deployment.servers, []);
      output = `SERVER_MANAGEMENT_OK ${paused.id}`;
    } else if (current.includes("SERVER_ASSIGNMENT_QA")) {
      const id = current.match(/SERVER_ASSIGNMENT_QA ([\w.-]+)/)?.[1];
      assert.ok(id);
      await tool("tools_load", {
        module: "sessions",
        tools: ["session_send", "session_assignment_get"],
      });
      const assignment = {
        module: "sessions",
        tool: "session_send",
        arguments: {
          id,
          commandId: "server-assignment-qa",
          instruction: "Complete the assigned fixture turn",
        },
      };
      const receipt = await tool("tools_call", assignment);
      assert.equal(receipt.sessionId, id);
      assert.equal((await tool("tools_call", assignment)).queuedRunId, receipt.queuedRunId);
      const lookup = await tool("tools_read", {
        module: "sessions",
        tool: "session_assignment_get",
        arguments: { queuedRunId: receipt.queuedRunId },
      });
      assert.equal(lookup.queuedRunId, receipt.queuedRunId);
      output = "SERVER_ASSIGNMENT_OK";
    } else if (current.includes("SERVER_ORGANIZE_QA")) {
      const id = current.match(/SERVER_ORGANIZE_QA ([\w.-]+)/)?.[1];
      assert.ok(id);
      await tool("tools_load", {
        module: "concierge",
        tools: ["lumo_organize_work", "lumo_organize_apply"],
      });
      const options = { query: "Server organization fixture" };
      let preview = await read("lumo_organize_work", options);
      let candidate = preview.items.find(({ sessionId }) => sessionId === id);
      // Receiving the final message can precede the queue recording completion.
      for (let attempt = 0; candidate?.busy && attempt < 50; attempt++) {
        await delay(100);
        preview = await read("lumo_organize_work", options);
        candidate = preview.items.find(({ sessionId }) => sessionId === id);
      }
      assert.ok(candidate?.assignable, JSON.stringify(candidate));
      const args = {
        ...options,
        requestId: "server-organize-qa",
        fingerprint: preview.fingerprint,
        items: [{ sessionId: id, name: "Organized on Server" }],
      };
      assert.equal((await call("lumo_organize_apply", args)).applied, true);
      assert.equal((await call("lumo_organize_apply", args)).replayed, true);
      output = "SERVER_ORGANIZE_OK";
    } else if (prompt.includes("SERVER_LIBRARY_QA")) {
      const use = (module, name, args = {}, write = false) =>
        tool(write ? "tools_call" : "tools_read", { module, tool: name, arguments: args });
      const load = (module, tools) => tool("tools_load", { module, tools });
      await load("roles", ["role_create", "role_get", "role_update", "role_delete"]);
      const role = {
        id: "server-library-role",
        role: { name: "Server role QA", identity: "Verify role management" },
      };
      const created = await use("roles", "role_create", role, true);
      const updated = await use(
        "roles",
        "role_update",
        { id: role.id, revision: created.revision, archived: true },
        true,
      );
      assert.ok(updated.role.archivedAt);
      const stale = await raw("tools_call", {
        module: "roles",
        tool: "role_delete",
        arguments: { id: role.id, revision: created.revision },
      });
      assert.equal(stale.isError, true);
      assert.equal((await use("roles", "role_get", { id: role.id })).revision, updated.revision);
      assert.equal(
        (await use("roles", "role_delete", { id: role.id, revision: updated.revision }, true))
          .deleted,
        true,
      );

      await load("sessions", [
        "session_create",
        "session_update",
        "session_search",
        "session_delete",
      ]);
      const conversation = { id: "server-library-session", name: "MCP session QA" };
      const opened = await use("sessions", "session_create", conversation, true);
      assert.equal(opened.session.name, conversation.name);
      const renamed = await use(
        "sessions",
        "session_update",
        { id: conversation.id, revision: opened.revision, name: "Renamed on Server" },
        true,
      );
      assert.equal(renamed.session.name, "Renamed on Server");
      const history = await use("sessions", "session_search", {
        query: "Ordinary conversation in the background",
        semantic: false,
      });
      assert.ok(
        history.items.some(({ excerpt }) =>
          excerpt.includes("Ordinary conversation in the background"),
        ),
        JSON.stringify(history),
      );
      assert.equal(
        (
          await use(
            "sessions",
            "session_delete",
            { id: conversation.id, revision: renamed.revision },
            true,
          )
        ).deleted,
        true,
      );

      await load("task_inbox", ["task_inbox_list", "task_inbox_get"]);
      const tasks = await use("task_inbox", "task_inbox_list");
      const proposal = tasks.items.find(
        ({ title }) => title === "Scheduled verification follow-up",
      );
      assert.ok(proposal);
      assert.equal(
        (await use("task_inbox", "task_inbox_get", { id: proposal.id })).id,
        proposal.id,
      );

      await load("workflows", ["workflow_list", "workflow_get"]);
      assert.ok(
        (await use("workflows", "workflow_list")).items.some(({ id }) => id === "qa-workflow"),
      );
      assert.equal(
        (await use("workflows", "workflow_get", { id: "qa-workflow" })).definition.start,
        "ask",
      );
      output = "SERVER_LIBRARY_OK";
    } else if (/SERVER_KNOWLEDGE_QA (PRIMARY|ALTERNATE)/.test(prompt)) {
      const [, collection, foreignChunk] = prompt.match(
        /SERVER_KNOWLEDGE_QA (PRIMARY|ALTERNATE)(?: ([a-zA-Z0-9:_-]+))?/,
      );
      await tool("tools_load", {
        module: "knowledge",
        tools: ["knowledge_search", "knowledge_read"],
      });
      const knowledge = (name, args) => ({ module: "knowledge", tool: name, arguments: args });
      const found = await tool(
        "tools_read",
        knowledge("knowledge_search", { query: "lighthouse protocol" }),
      );
      assert.equal(found.results.length, 1);
      const chunkId = found.results[0].id;
      const excerpt = await tool("tools_read", knowledge("knowledge_read", { chunkId }));
      assert.match(excerpt.results[0].text, new RegExp(`${collection} lighthouse protocol`));
      if (foreignChunk) {
        const denied = await raw(
          "tools_read",
          knowledge("knowledge_read", { chunkId: foreignChunk }),
        );
        assert.equal(denied.isError, true);
      }
      output = `SERVER_KNOWLEDGE_OK ${chunkId}`;
    } else if (memoryCommand === "SAVE") {
      await tool("tools_load", { module: "memory", tools: ["memory_remember"] });
      const id = prompt.match(/sourceRunId=([a-zA-Z0-9_.-]+)/)?.[1];
      assert.ok(id, "the admitted turn has no memory source");
      const quote = "以后在这个项目默认用星图校验作为验收步骤";
      const remember = (sourceRunId) =>
        raw("tools_call", {
          module: "memory",
          tool: "memory_remember",
          arguments: { sourceRunId, content: quote, type: "instruction", quote },
        });
      const denied = await remember("unknown-run");
      assert.equal(denied.isError, true);
      const receipt = await remember(id);
      assert.ok(!receipt.isError, receipt.content?.[0]?.text);
      assert.equal(JSON.parse(receipt.content[0].text).state, "active");
      output = "SERVER_MEMORY_SAVED";
    } else if (memoryCommand === "RECALL") {
      await tool("tools_load", { module: "concierge", tools: ["lumo_projects", "lumo_recall"] });
      const project = (await read("lumo_projects")).items.find(
        (item) => item.name === "Relay test project",
      );
      assert.ok(project);
      const recalled = await read("lumo_recall", { workspaceId: project.id, query: "星图校验" });
      assert.match(JSON.stringify(recalled), /星图校验/);
      output = "SERVER_MEMORY_RECALLED";
    } else if (prompt.includes("PLUGIN_PUSH_NATIVE_QA")) {
      const event = prompt
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .find((value) => value?.body === "PLUGIN_PUSH_NATIVE_QA");
      assert.equal(event?.pluginId, "qa.concierge-push");
      assert.match(prompt, /本次待处理的外部插件事件/);
      assert.doesNotMatch(prompt, /最后一条用户请求/);
      const state = await read("lumo_state");
      assert.match(state.objective, /外部插件事件/);
      await tool("tools_load", { module: "schedules" });
      const create = {
        module: "schedules",
        tool: "schedule_create",
        arguments: {
          requestId: "server-concierge-plan",
          name: "Plan from Server concierge",
          prompt: "Review the incoming event",
          frequency: "interval",
          intervalMinutes: 300,
        },
      };
      assert.equal((await raw("tools_call", create)).isError, true);
      const plan = await tool("tools_call", create);
      const paused = await tool("tools_call", {
        module: "schedules",
        tool: "schedule_update",
        arguments: { id: plan.id, revision: plan.revision, enabled: false },
      });
      assert.equal(paused.enabled, false);
      await tool("tools_load", { module: "resources" });
      const rule = await tool("tools_call", {
        module: "resources",
        tool: "resource_create",
        arguments: {
          scope: "global",
          kind: "rule",
          name: "Server concierge QA",
          content: "Review this event",
        },
      });
      const readRule = await tool("tools_read", {
        module: "resources",
        tool: "resource_get",
        arguments: { scope: "global", path: rule.path },
      });
      assert.equal(readRule.content, "Review this event");
      await call("lumo_goal", {
        action: "complete",
        revision: (await read("lumo_state")).revision,
      });
      output = `PLUGIN_PUSH_NATIVE_OK ${paused.id}`;
    } else if (prompt.includes("HEADLESS_ASSISTANT_ORDINARY_QA")) {
      const state = await read("lumo_state");
      assert.match(state.objective, /HEADLESS_ASSISTANT_ORDINARY_QA/);
      output = "HEADLESS_ORDINARY_ASSISTANT_READY";
    } else if (prompt.includes("HEADLESS_ASSISTANT_QA")) {
      const state = await read("lumo_state");
      const projects = await read("lumo_projects");
      const workspace = projects.items.find((item) => item.name === "Relay test project");
      assert.ok(workspace);
      const work = await read("lumo_task");
      if (!work.items.length) {
        await call("lumo_dispatch", {
          kind: "session",
          requestId: "headless-qa",
          title: "Headless child QA",
          instruction: "Inspect the sample project",
          roleId: "qa-role",
          workspaceIds: [workspace.id],
        });
        output = "HEADLESS_ASSISTANT_DISPATCHED";
      } else {
        const entry = await read("lumo_task", { id: work.items[0].id });
        assert.equal(entry.status, "succeeded");
        await call("lumo_goal", { action: "complete", revision: state.revision });
        output = "HEADLESS_ASSISTANT_COMPLETE";
      }
    } else if (current.startsWith("PERSONAL_TOOLS_QA ")) {
      output = await verifyPersonalTools({
        tool,
        raw,
        info: JSON.parse(current.split("\n")[0].slice("PERSONAL_TOOLS_QA ".length)),
      });
    } else if (prompt.includes("[Lumo 子任务回执") && prompt.includes("ORGANIZE_LUMO")) {
      const work = await read("lumo_task");
      assert.equal(work.total, 1, JSON.stringify(work));
      const result = await read("lumo_task", { id: work.items[0].id, waitMs: 1000 });
      assert.equal(result.status, "succeeded", JSON.stringify(result));
      assert.ok(result.result.includes("WORKER_SUCCESS"));
      const state = await read("lumo_state");
      await call("lumo_goal", { action: "complete", revision: state.revision });
      output = "ORGANIZE_LUMO_OK: 散落会话已整理并创建正式任务";
    } else if (current.startsWith("ORGANIZE_LUMO")) {
      await tool("tools_load", {
        module: "concierge",
        tools: ["lumo_organize_work", "lumo_organize_apply", "lumo_dispatch", "lumo_task"],
      });
      const preview = await read("lumo_organize_work", { sinceDays: 30, limit: 20 });
      assert.equal(preview.items.length, 2, JSON.stringify(preview));
      const unique = preview.items.find((item) => item.title === "散落 · 登录修复");
      const ambiguous = preview.items.find((item) => item.title === "散落 · 待确认");
      assert.equal(unique.suggestedWorkspaceId, "qa-project");
      assert.equal(unique.assignable, true);
      assert.equal(ambiguous.suggestedWorkspaceId, null);
      assert.equal(ambiguous.matchReason, "没有唯一的项目目录匹配");
      const refused = await raw("tools_call", {
        module: "concierge",
        tool: "lumo_organize_apply",
        arguments: {
          requestId: "organize-ambiguous",
          fingerprint: preview.fingerprint,
          sinceDays: 30,
          items: [{ sessionId: ambiguous.sessionId, name: "不应自动关联" }],
        },
      });
      assert.equal(refused.isError, true, refused.content?.[0]?.text);
      assert.match(refused.content?.[0]?.text || "", /唯一.*匹配/);
      const applyArgs = {
        requestId: "organize-sessions",
        fingerprint: preview.fingerprint,
        sinceDays: 30,
        items: [{ sessionId: unique.sessionId, name: "整理 · 登录修复" }],
      };
      const applied = await call("lumo_organize_apply", applyArgs);
      assert.equal(applied.applied, true, JSON.stringify(applied));
      assert.equal(applied.changed.length, 1);
      const replay = await call("lumo_organize_apply", applyArgs);
      assert.equal(replay.applied, true, JSON.stringify(replay));
      assert.equal(replay.changed.length, 1, JSON.stringify(replay));
      const after = await read("lumo_organize_work", { sinceDays: 30, limit: 20 });
      const organized = after.items.find((item) => item.sessionId === unique.sessionId);
      assert.equal(organized.currentWorkspaceId, "qa-project");
      assert.equal(organized.title, "整理 · 登录修复");
      const stillAmbiguous = after.items.find((item) => item.sessionId === ambiguous.sessionId);
      assert.equal(stillAmbiguous.currentWorkspaceId, null);
      const task = await call("lumo_dispatch", {
        requestId: "organized-task",
        title: "整理后的登录修复任务",
        instruction: "WORKER_LUMO_SUCCESS ORGANIZED_TASK",
        workspaceIds: ["qa-project"],
      });
      const result = await read("lumo_task", { id: task.id, waitMs: 25000 });
      assert.equal(result.status, "succeeded", JSON.stringify(result));
      assert.equal(result.workspaceIds[0], "qa-project");
      const state = await read("lumo_state");
      await call("lumo_goal", { action: "complete", revision: state.revision });
      output = "ORGANIZE_LUMO_OK: 散落会话已整理并创建正式任务";
    } else if (prompt.includes("QA_PRIOR_TEAM_BUILD")) {
      assert.match(prompt, /原团队交接 \[prior-handoff\]/);
      assert.match(prompt, /团队复核完成/);
      await tool("tools_load", { module: "team_context", tools: ["team_context_read"] });
      const context = await tool("tools_read", {
        module: "team_context",
        tool: "team_context_read",
        arguments: { id: "prior-handoff" },
      });
      const handoff = JSON.parse(context.text);
      assert.ok(
        handoff.records.some(
          ({ kind, preview }) => kind === "outcome" && preview.includes("团队复核完成"),
        ),
      );
      await writeFile(join(session.cwd, "team-followup.txt"), handoff.sessionId);
      output = "团队依据原交接继续实施。";
    } else if (prompt.includes("QA_PRIOR_TEAM_REVIEW")) {
      assert.ok(await readFile(join(session.cwd, "team-followup.txt"), "utf8"));
      output = "续接团队复核完成。";
    } else if (prompt.includes("QA_CONTINUATION_TEAM_BUILD")) {
      await writeFile(
        join(session.cwd, "team-implementation.txt"),
        "implemented by the first role",
      );
      output = "团队实施完成。";
    } else if (prompt.includes("QA_CONTINUATION_TEAM_REVIEW")) {
      const content = await readFile(join(session.cwd, "team-implementation.txt"), "utf8");
      assert.equal(content, "implemented by the first role");
      await writeFile(join(session.cwd, "team-review.txt"), "reviewed after implementation");
      output = "团队复核完成。";
    } else if (current.startsWith("QA_CONTINUATION_REUSE_WORKER")) {
      await writeFile(join(session.cwd, "reused-session.txt"), "continued in original session");
      output = "原会话续接完成。";
    } else if (current.startsWith("QA_CONTINUATION_REMOVABLE")) {
      await new Promise((resolve) => setTimeout(resolve, 75000));
      await writeFile(join(session.cwd, "deleted-task-late-write.txt"), "should have been stopped");
      output = "删除验收的慢任务执行完毕。";
    } else if (current.includes("[Lumo 子任务回执") && prompt.includes("LUMO_QA_CONTINUATION_")) {
      const work = await read("lumo_task");
      assert.ok(
        work.items.every((item) => ["succeeded", "deleted", "failed"].includes(item.status)),
        JSON.stringify(work),
      );
      if (prompt.includes("LUMO_QA_CONTINUATION_DELETE")) {
        const deleted = work.items.find((item) => item.status === "deleted");
        assert.ok(deleted, "管家续接时没有收到永久删除回执");
        assert.ok(deleted.notice.includes("永久删除"));
        assert.equal((await read("lumo_task", { id: deleted.id, waitMs: 3000 })).status, "deleted");
        const dependent = work.items.find((item) => item.title === "删除验收的下游");
        assert.match(dependent.error, /前置任务已永久删除/);
        assert.equal(dependent.runId, null);
        const replay = await raw("tools_call", {
          module: "concierge",
          tool: "lumo_dispatch",
          arguments: {
            requestId: "deletion-first",
            title: "删除验收的上游",
            instruction: "QA_CONTINUATION_REMOVABLE",
            workspaceIds: ["qa-project"],
          },
        });
        assert.match(replay.content[0].text, /永久删除/);
        output = "DELETED_NOTICE：你已永久删除原任务，下游工作没有启动。";
      } else if (prompt.includes("LUMO_QA_CONTINUATION_TEAM")) {
        const team = work.items.find((item) => item.teamId);
        const result = await read("lumo_task", { id: team.id });
        assert.deepEqual(
          result.tasks.map((step) => step.status),
          ["completed", "completed"],
        );
        output = result.result.some(({ text }) => text.includes("续接团队复核完成"))
          ? "TEAM_PRIOR_RESULT：已依据原团队交接完成后续工作。"
          : "TEAM_RESULT：团队实施和复核已完成。";
      } else {
        output = "CONTINUATION_RESULT：已经核对工作完成。";
      }
      const state = await read("lumo_state");
      await call("lumo_goal", { action: "complete", revision: state.revision });
    } else if (current.startsWith("LUMO_QA_CONTINUATION_LOOKUP")) {
      await tool("tools_load", { module: "concierge", tools: ["lumo_find_work", "lumo_continue"] });
      const found = await read("lumo_find_work", { workspaceId: "qa-project", query: "验收候选" });
      assert.deepEqual(
        found.sessions.items.map((entry) => entry.title).sort(),
        ["验收候选 · 导出工作", "验收候选 · 登录修复"].sort(),
      );
      assert.equal(found.tasks.items.length, 0);
      const target = found.sessions.items.find((entry) => entry.title.endsWith("登录修复"));
      assert.ok(target.continuable);
      const continued = await call("lumo_continue", {
        id: target.id,
        kind: "session",
        workspaceId: "qa-project",
        commandId: "continue-found",
        instruction: "QA_CONTINUATION_REUSE_WORKER",
      });
      assert.equal(continued.work.sessionId, target.id);
      output = "REUSED_EXISTING：已沿用登录修复的原会话。";
    } else if (current.startsWith("LUMO_QA_CONTINUATION_SETUP")) {
      await tool("tools_load", {
        module: "concierge",
        tools: ["lumo_project_setup", "lumo_find_work"],
      });
      const editing = current.startsWith("LUMO_QA_CONTINUATION_SETUP_EDIT");
      const cancelling = current.startsWith("LUMO_QA_CONTINUATION_SETUP_CANCEL");
      const projects = await read("lumo_projects");
      if (editing)
        assert.equal(
          projects.items.find((p) => p.id === "qa-no-directory").hasWorkingDirectory,
          false,
        );
      const result = await raw("tools_call", {
        module: "concierge",
        tool: "lumo_project_setup",
        arguments: editing
          ? { workspaceId: "qa-no-directory" }
          : { name: cancelling ? "取消的项目" : "对话创建的项目" },
      });
      if (cancelling) {
        assert.equal(result.isError, true);
        assert.equal((await read("lumo_task")).total, 0);
        output = "SETUP_CANCELLED";
      } else {
        assert.ok(!result.isError, result.content[0].text);
        const selected = JSON.parse(result.content[0].text);
        if (editing) assert.equal(selected.workspaceId, "qa-no-directory");
        assert.equal(selected.hasWorkingDirectory, true);
        const existing = await read("lumo_find_work", { workspaceId: selected.workspaceId });
        assert.equal(existing.tasks.items.length, 0);
        const task = await call("lumo_dispatch", {
          requestId: "after-project-setup",
          workspaceIds: [selected.workspaceId],
          title: editing ? "补齐项目后的工作" : "新项目的原请求",
          instruction: "WORKER_LUMO_SUCCESS project setup",
        });
        assert.equal(task.workspaceIds[0], selected.workspaceId);
        output = "SETUP_CONTINUED：已接续保存前的原请求。";
      }
    } else if (current.startsWith("LUMO_QA_CONTINUATION_TEAM")) {
      await tool("tools_load", { module: "concierge", tools: ["lumo_team_dispatch"] });
      const args = {
        requestId: "team-plan",
        workspaceId: "qa-project",
        title: "协作实施与复核",
        objective: "从实施到检查交付形成同一团队记录。",
        coordinatorId: "qa-implementer",
        tasks: [
          {
            id: "implementation",
            roleId: "qa-implementer",
            title: "完成实施",
            instruction: "QA_CONTINUATION_TEAM_BUILD",
            deliverable: "实施验证文件",
          },
          {
            id: "review",
            roleId: "qa-reviewer",
            title: "独立复核",
            instruction: "QA_CONTINUATION_TEAM_REVIEW",
            deliverable: "复核记录",
            dependsOn: ["implementation"],
          },
        ],
      };
      if (current.startsWith("LUMO_QA_CONTINUATION_TEAM_PRIOR")) {
        const priorTeamSessionId = current.split("\n")[0].split(" ")[1];
        await tool("tools_load", { module: "concierge", tools: ["lumo_continue"] });
        const foreign = current.startsWith("LUMO_QA_CONTINUATION_TEAM_PRIOR_FOREIGN");
        const proposed = {
          ...args,
          requestId: "team-followup",
          priorTeamSessionId,
          title: "根据原交接跟进",
          tasks: args.tasks.map((task, index) => ({
            ...task,
            instruction: index === 0 ? "QA_PRIOR_TEAM_BUILD" : "QA_PRIOR_TEAM_REVIEW",
          })),
        };
        const failure = await raw("tools_call", {
          module: "concierge",
          tool: "lumo_team_dispatch",
          arguments: foreign
            ? proposed
            : {
                ...proposed,
                requestId: "wrong-team-project",
                workspaceId: "qa-other-project",
              },
        });
        assert.equal(failure.isError, true);
        assert.match(failure.content[0].text, foreign ? /不属于当前管家会话/ : /项目不一致/);
        if (foreign) {
          output = "TEAM_PRIOR_SCOPE_OK";
        } else {
          const closed = await raw("tools_call", {
            module: "concierge",
            tool: "lumo_continue",
            arguments: {
              kind: "team",
              id: priorTeamSessionId,
              commandId: "completed-team",
              instruction: "继续工作",
            },
          });
          assert.equal(closed.isError, true);
          assert.match(closed.content[0].text, /priorTeamSessionId/);
          const accepted = await call("lumo_team_dispatch", proposed);
          assert.ok(accepted.teamId && accepted.sessionId !== priorTeamSessionId);
          output = "TEAM_PRIOR_STARTED";
        }
      } else if (current.startsWith("LUMO_QA_CONTINUATION_TEAM_DENY")) {
        const rejected = await raw("tools_call", {
          module: "concierge",
          tool: "lumo_team_dispatch",
          arguments: args,
        });
        assert.equal(rejected.isError, true);
        assert.equal((await read("lumo_task")).total, 0);
        output = "TEAM_DENIED";
      } else {
        const accepted = await call("lumo_team_dispatch", args);
        assert.ok(accepted.teamId);
        const replay = await call("lumo_team_dispatch", args);
        assert.equal(replay.id, accepted.id);
        const conflict = await raw("tools_call", {
          module: "concierge",
          tool: "lumo_team_dispatch",
          arguments: { ...args, title: "冲突方案" },
        });
        assert.equal(conflict.isError, true);
        output = "TEAM_STARTED";
      }
    } else if (current.startsWith("LUMO_QA_CONTINUATION_DELETE")) {
      const first = await call("lumo_dispatch", {
        requestId: "deletion-first",
        title: "删除验收的上游",
        instruction: "QA_CONTINUATION_REMOVABLE",
        workspaceIds: ["qa-project"],
      });
      await call("lumo_dispatch", {
        requestId: "deletion-downstream",
        title: "删除验收的下游",
        instruction: "WORKER_LUMO_SUCCESS should stay blocked",
        workspaceIds: ["qa-project"],
        dependencies: [first.id],
      });
      output = "DELETION_WAITING";
    } else if (current.startsWith("LUMO_QA_CONTINUATION_QUERY_DELETED")) {
      await tool("tools_load", { module: "concierge", tools: ["lumo_continue"] });
      const work = await read("lumo_task");
      const deleted = work.items.find((item) => item.status === "deleted");
      assert.ok(deleted && !deleted.sessionId && !deleted.instruction);
      const response = await raw("tools_call", {
        module: "concierge",
        tool: "lumo_continue",
        arguments: {
          id: deleted.id,
          kind: "task",
          commandId: "should-not-resume-deleted",
          instruction: "不应恢复",
          workspaceId: "qa-project",
        },
      });
      assert.equal(response.isError, true);
      assert.match(response.content[0].text, /永久删除/);
      output = "DELETED_QUERY：这项任务已被你永久删除，原入口已关闭。";
    } else if (current.includes("QA_CLOSURE_AFTER_ACCEPT")) {
      await writeFile(join(session.cwd, "closure.txt"), "follow-up after approval");
      output = "验收后的补充修改已完成。";
    } else if (current.includes("QA_CLOSURE_REWORK")) {
      await writeFile(join(session.cwd, "closure.txt"), "revised delivery");
      output = "修改已完成。交付文件 closure.txt 已更新。";
    } else if (current.startsWith("WORKER_LUMO_CLOSURE")) {
      const answer = await requestClient("item/tool/requestUserInput", {
        sessionId: params.sessionId,
        questions: [
          { id: "scope", question: "这次需要验收哪一项？", options: [{ label: "交付文件" }] },
        ],
      });
      assert.deepEqual(answer.answers.scope.answers, ["交付文件"]);
      const approval = await requestClient("session/request_permission", {
        sessionId: params.sessionId,
        toolCall: { toolCallId: "closure-write", title: "写入验收交付文件" },
        options: [
          { optionId: "allow", name: "允许", kind: "allow_once" },
          { optionId: "deny", name: "拒绝", kind: "reject_once" },
        ],
      });
      assert.deepEqual(approval.outcome, { outcome: "selected", optionId: "allow" });
      await writeFile(join(session.cwd, "closure.txt"), "first delivery");
      output = "交付文件 closure.txt 已就绪，请审核。";
    } else if (current.startsWith("CLOSURE_LUMO_TASK")) {
      await tool("tools_load", { module: "concierge", tools: ["lumo_progress"] });
      const update = {
        requestId: "closure-briefing",
        text: "我会核对交付文件和验收范围。",
      };
      const posted = await call("lumo_progress", update);
      assert.equal((await call("lumo_progress", update)).messageId, posted.messageId);
      await call("lumo_dispatch", {
        requestId: "closure-task",
        title: "交付闭环验收",
        instruction: "WORKER_LUMO_CLOSURE",
      });
      output = "已安排交付闭环验收。";
    } else if (
      current.startsWith("CLOSURE_LUMO_CONTINUE") ||
      current.startsWith("CLOSURE_LUMO_REOPEN")
    ) {
      await tool("tools_load", { module: "concierge", tools: ["lumo_continue"] });
      const before = (await read("lumo_task")).items.find((item) => item.title === "交付闭环验收");
      const reopening = current.startsWith("CLOSURE_LUMO_REOPEN");
      assert.equal(before.stage, reopening ? "done" : "review");
      const args = {
        id: before.id,
        kind: "task",
        commandId: reopening ? "closure-after-accept" : "closure-followup",
        instruction: reopening ? "QA_CLOSURE_AFTER_ACCEPT" : "QA_CLOSURE_REWORK",
      };
      const queued = await call("lumo_continue", args);
      assert.equal(queued.work.sessionId, before.sessionId);
      assert.equal((await call("lumo_continue", args)).queuedRunId, queued.queuedRunId);
      output = reopening ? "已继续已验收的原任务。" : "已把补充验证交给原执行会话。";
    } else if (current.includes("[Lumo 子任务回执") && prompt.includes("交付闭环验收")) {
      const { items } = await read("lumo_task");
      const review = await read("lumo_task", { id: items[0].id });
      assert.equal(review.status, "succeeded");
      assert.equal(review.stage, "review");
      if (!review.result.includes("已就绪")) {
        const state = await read("lumo_state");
        await call("lumo_goal", { action: "complete", revision: state.revision });
      }
      output = "交付已准备好，可以在当前对话审核。";
    } else if (prompt.includes("LARGE_CATALOG_LUMO")) {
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
    } else if (current.includes("[Lumo 子任务回执") && prompt.includes("ONEOFF_LUMO：")) {
      const state = await read("lumo_state");
      assert.equal(state.steps.length, 1);
      const result = await read("lumo_task", { id: state.steps[0].taskId });
      assert.equal(result.status, "succeeded");
      assert.ok(result.result.includes("WORKER_SUCCESS"));
      await call("lumo_goal", { action: "complete", revision: state.revision });
      output = "ONEOFF_LUMO_OK: received the independent session's result";
    } else if (current.startsWith("ONEOFF_LUMO_REPLAY")) {
      const work = await read("lumo_task");
      const result = await read("lumo_task", {
        id: work.items.find((item) => item.title === "一次性项目检查").id,
      });
      assert.equal(result.status, "succeeded");
      assert.ok(result.result.includes("WORKER_SUCCESS"));
      output = "ONEOFF_REPLAY_OK: reused original child and receipt";
    } else if (current.startsWith("ONEOFF_LUMO：")) {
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
      output = "ONEOFF_LUMO_WAITING";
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
        const progress = await read("lumo_task", { id: first.id });
        assert.ok(
          ["queued", "running", "succeeded"].includes(progress.status),
          JSON.stringify(progress),
        );
        if (progress.status === "queued") assert.ok(progress.waiting);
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
        output = "PROJECT_LUMO_WAITING: checkpoint saved before collecting child results";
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
async function handle(message) {
  try {
    let result = {};
    if (message.method === "initialize")
      result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
    else if (["session/new", "session/load"].includes(message.method)) {
      const sessionId = message.params.sessionId || `memory-thread-${process.pid}-${++sequence}`;
      const server = message.params.mcpServers.find((s) => s.name === "lumo_tools");
      assert.ok(server || message.params.mcpServers.length === 0, "deferred tool gateway missing");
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
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.id == null) continue;
  if (message.method) void handle(message);
  else {
    const respond = clientRequests.get(message.id);
    clientRequests.delete(message.id);
    respond?.(message);
  }
}
