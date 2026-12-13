import { createInterface } from "node:readline";
import { writeFileSync, rmSync, appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const historyFile = process.env.LUMO_CHECKPOINT_HISTORY;
const history = () =>
  historyFile && existsSync(historyFile)
    ? JSON.parse(readFileSync(historyFile, "utf8"))
    : { "checkpoint-thread": [] };
const save = (value) => {
  if (historyFile) writeFileSync(historyFile, JSON.stringify(value));
};
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  switch (value.method) {
    case "initialize":
      reply({ capabilities: {} });
      break;
    case "account/read":
      reply({ account: { planType: "plus" } });
      break;
    case "config/read":
      reply({ config: {} });
      break;
    case "thread/start":
      reply({ thread: { id: "checkpoint-thread" } });
      break;
    case "thread/resume":
      reply({ thread: { id: value.params.threadId || "checkpoint-thread" } });
      break;
    case "thread/goal/get":
      reply({ goal: null });
      break;
    case "thread/turns/list":
      reply({ data: history()[value.params.threadId] || [], nextCursor: null });
      break;
    case "thread/fork": {
      if (!value.params.deferGoalContinuation || !value.params.excludeTurns)
        throw Error("unsafe native fork");
      const data = history(),
        source = data[value.params.threadId] || [],
        boundary = source.findIndex((t) => t.id === value.params.beforeTurnId);
      if (boundary < 0) throw Error("missing boundary");
      const id = "fork-" + Date.now();
      data[id] = source.slice(0, boundary);
      save(data);
      if (process.env.LUMO_CHECKPOINT_LOG)
        appendFileSync(
          process.env.LUMO_CHECKPOINT_LOG,
          JSON.stringify({
            kind: "fork",
            source: value.params.threadId,
            thread: id,
            beforeTurn: value.params.beforeTurnId,
            at: Date.now(),
          }) + "\n",
        );
      reply({ thread: { id } });
      break;
    }
    case "turn/start": {
      const pause = process.env.LUMO_CHECKPOINT_PAUSE;
      if (pause && existsSync(pause)) {
        rmSync(pause);
        if (process.env.LUMO_CHECKPOINT_LOG)
          appendFileSync(
            process.env.LUMO_CHECKPOINT_LOG,
            JSON.stringify({ kind: "unacknowledged", pid: process.pid, at: Date.now() }) + "\n",
          );
        break;
      }
      const turn = "turn-" + Date.now();
      reply({ turn: { id: turn } });
      notify("turn/started", { turn: { id: turn } });
      const cwd = process.env.LUMO_CHECKPOINT_PROJECT;
      if (cwd) {
        writeFileSync(join(cwd, "notes.md"), "# Agent 更新\n\n执行后的内容\n");
        writeFileSync(join(cwd, "created.txt"), "created\n");
        rmSync(join(cwd, "deleted.txt"), { force: true });
      }
      if (process.env.LUMO_CHECKPOINT_LOG)
        appendFileSync(
          process.env.LUMO_CHECKPOINT_LOG,
          JSON.stringify({ kind: "turn", turnId: turn, at: Date.now(), pid: process.pid }) + "\n",
        );
      setTimeout(() => {
        const data = history(),
          thread = value.params.threadId || "checkpoint-thread";
        data[thread] ||= [];
        data[thread].push({
          id: turn,
          status: "completed",
          itemsView: "full",
          items: [
            { id: "user-" + turn, type: "userMessage", content: value.params.input },
            {
              id: "answer-" + turn,
              type: "agentMessage",
              text: "CHECKPOINT_RESULT 已修改项目文件。",
            },
          ],
        });
        save(data);
        notify("item/agentMessage/delta", {
          itemId: "answer",
          turnId: turn,
          delta: "CHECKPOINT_RESULT 已修改项目文件。",
        });
        notify("turn/completed", { turn: { id: turn, status: "completed" } });
      }, 80);
      break;
    }
    default:
      if (value.id != null) reply({});
  }
}
