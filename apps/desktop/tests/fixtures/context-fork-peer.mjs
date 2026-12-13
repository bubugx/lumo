import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const mode = process.env.LUMO_FORK_MODE || "valid";
const turns = [1, 2, 3].map((n) => ({
  id: `turn-${n}`,
  status: "completed",
  itemsView: "full",
  items: [
    { id: `user-${n}`, type: "userMessage", content: [{ type: "text", text: `prompt-${n}` }] },
    { id: `assistant-${n}`, type: "agentMessage", text: `answer-${n}` },
  ],
}));
let forked = [];
let sourceReads = 0;
let sourceGoalReads = 0;
let goalCleared = false;
const goal = (threadId) => ({
  threadId,
  objective: "Retained source goal",
  status: "active",
  tokenBudget: null,
  tokensUsed: 12,
  timeUsedSeconds: 3,
  createdAt: 1,
  updatedAt: 2,
});
const send = (v) => process.stdout.write(JSON.stringify(v) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (!message.method || message.id == null) continue;
  if (process.env.LUMO_FORK_LOG)
    appendFileSync(
      process.env.LUMO_FORK_LOG,
      JSON.stringify({ method: message.method, params: message.params }) + "\n",
    );
  let result = {};
  const p = message.params;
  if (message.method === "initialize") result = { userAgent: "context-peer" };
  else if (message.method === "thread/goal/get") {
    if (mode === "goal-unsupported") {
      send({ id: message.id, error: { code: -32601, message: "unknown method" } });
      continue;
    }
    if (p.threadId === "source") sourceGoalReads++;
    const inherited = mode.startsWith("goal-") && mode !== "goal-null";
    result = {
      goal: inherited && (p.threadId === "source" || !goalCleared) ? goal(p.threadId) : null,
    };
    if (mode === "goal-missing") result = {};
    if (mode === "goal-wrong-thread" && p.threadId === "fork") result.goal.threadId = "source";
    if (mode === "goal-malformed" && p.threadId === "fork") delete result.goal.status;
    if (mode === "goal-source-changed" && p.threadId === "source" && sourceGoalReads > 1)
      result.goal.tokensUsed++;
  } else if (message.method === "thread/goal/clear") {
    if (p.threadId !== "fork" || p.origin !== "automatic")
      throw Error("attempt to clear source or incorrect provenance");
    if (mode === "goal-clear-failed") {
      send({ id: message.id, error: { code: -32000, message: "clear failed" } });
      continue;
    }
    if (mode !== "goal-clear-ignored") goalCleared = true;
    if (mode === "goal-clear-changed-history")
      forked[0].items[1].text = "changed while clearing goal";
    result = mode === "goal-clear-missing" ? {} : { cleared: mode !== "goal-clear-false" };
  } else if (message.method === "thread/fork") {
    if (!p.deferGoalContinuation || !p.excludeTurns || p.lastTurnId)
      throw Error("unsafe fork request");
    const boundary = turns.findIndex((t) => t.id === p.beforeTurnId);
    forked = structuredClone(turns.slice(0, boundary));
    if (mode === "ignored") forked = structuredClone(turns);
    if (mode === "drop") forked = [];
    if (mode === "changed" && forked[0]) forked[0].items[0].content[0].text = "different";
    result = { thread: { id: mode === "same-thread" ? "source" : "fork" } };
  } else if (message.method === "thread/turns/list") {
    const data = structuredClone(p.threadId === "source" ? turns : forked);
    if (!p.cursor && p.threadId === "source") sourceReads++;
    if (mode === "source-changed" && p.threadId === "source" && sourceReads > 1)
      data[0].items[1].text = "changed by another process";
    if (mode === "active") data[0].status = "inProgress";
    if (mode === "summary") data.forEach((t) => (t.itemsView = "summary"));
    if (mode === "missing-view") data.forEach((t) => delete t.itemsView);
    const index = Number(p.cursor || 0);
    result = {
      data: data.slice(index, index + 1),
      nextCursor: index + 1 < data.length ? String(index + 1) : null,
    };
    if (mode === "duplicate" && index > 0) result.data = [data[0]];
    if (mode === "cursor" && index > 0) result.nextCursor = "1";
    if (mode === "malformed-cursor") result.nextCursor = 42;
  } else {
    send({ id: message.id, error: { code: -32601, message: "control-only fixture" } });
    continue;
  }
  send({ id: message.id, result });
}
