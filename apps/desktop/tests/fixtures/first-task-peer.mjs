// Deterministic ACP peer for the actual native first-task flow. No model service.
import { createInterface } from "node:readline";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const sessions = new Map();
const pending = new Map();
let sequence = 0;
function permission(params) {
  return new Promise((resolve, reject) => {
    const id = `first-task-permission-${++sequence}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error("permission timed out"));
    }, 30000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) reject(Error(JSON.stringify(message.error)));
      else resolve(message.result);
    });
    send({ jsonrpc: "2.0", id, method: "session/request_permission", params });
  });
}
async function handle(request) {
  const reply = (result) => send({ jsonrpc: "2.0", id: request.id, result });
  if (pending.has(request.id)) {
    pending.get(request.id)(request);
    pending.delete(request.id);
    return;
  }
  if (request.method === "initialize")
    reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  else if (["session/new", "session/load"].includes(request.method)) {
    const id = request.params.sessionId || `first-task-${process.pid}-${++sequence}`;
    sessions.set(id, { cwd: request.params.cwd });
    reply({ sessionId: id });
  } else if (request.method === "session/prompt") {
    const { sessionId } = request.params;
    const { cwd } = sessions.get(sessionId);
    const prompt = JSON.stringify(request.params.prompt);
    const kind = prompt.includes("LUMO_QA_CANCEL_TASK")
      ? "cancel"
      : prompt.includes("LUMO_QA_OWN_TASK")
        ? "own"
        : "sample";
    await appendFile(
      process.env.LUMO_FIRST_TASK_QA_LOG,
      JSON.stringify({ sessionId, cwd, kind }) + "\n",
    );
    if (kind === "cancel") {
      await new Promise((resolve) => (sessions.get(sessionId).cancel = resolve));
      reply({ stopReason: "cancelled" });
      return;
    }
    if (kind === "own") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "自己的第二项任务已完成。" },
          },
        },
      });
      reply({ stopReason: "end_turn" });
      return;
    }
    const approval = await permission({
      sessionId,
      toolCall: { toolCallId: "first-task-write", title: "创建入门示例待办清单" },
      options: [
        { optionId: "allow", name: "允许", kind: "allow_once" },
        { optionId: "deny", name: "拒绝", kind: "reject_once" },
      ],
    });
    if (approval.outcome?.optionId !== "allow") {
      reply({ stopReason: "cancelled" });
      return;
    }
    const name = "Lumo-待办清单.md";
    await writeFile(
      join(cwd, name),
      "# 第一次体验 Lumo\n\n- [ ] 整理本周资料\n- [ ] 检查待处理事项\n- [ ] 记录下一步计划\n",
    );
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `已生成 [待办清单](${name})。` },
        },
      },
    });
    reply({ stopReason: "end_turn" });
  } else if (request.method === "session/cancel") {
    sessions.get(request.params.sessionId)?.cancel?.();
    if (request.id !== undefined) reply({});
  } else if (request.id !== undefined) reply({});
}
for await (const line of createInterface({ input: process.stdin })) {
  void handle(JSON.parse(line)).catch((error) => {
    process.stderr.write(String(error) + "\n");
    process.exitCode = 1;
  });
}
