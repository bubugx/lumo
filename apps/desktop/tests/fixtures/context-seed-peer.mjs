import { createInterface } from "node:readline";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const file = process.env.LUMO_SEED_HISTORY,
  log = process.env.LUMO_SEED_LOG,
  mode = process.env.LUMO_SEED_MODE;
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const history = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line),
    p = message.params || {};
  if (!message.method || message.id == null) continue;
  appendFileSync(log, JSON.stringify({ method: message.method, params: p }) + "\n");
  const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  if (message.method === "initialize") reply({ capabilities: {} });
  else if (message.method === "account/read") reply({ account: { planType: "plus" } });
  else if (message.method === "config/read") reply({ config: {} });
  else if (message.method === "thread/resume") reply({ thread: { id: p.threadId } });
  else if (message.method === "thread/turns/list") {
    if (p.sortDirection !== "asc" || p.itemsView !== "full" || p.cursor !== null)
      throw Error("Unsafe head query");
    const all = history();
    reply({ data: all.slice(0, 1), nextCursor: all.length > 1 ? "more" : null });
  } else if (message.method === "turn/start") {
    const all = history(),
      id = `seed-turn-${all.length + 1}`;
    all.push({
      id,
      status: "completed",
      itemsView: "full",
      items: [{ id: `user-${id}`, type: "userMessage", content: p.input }],
    });
    writeFileSync(file, JSON.stringify(all));
    // Persist actual input, then lose its wire acknowledgement as a crashed CLI
    // could. A retry must discover that history rather than seeding it again.
    if (existsSync(mode) && readFileSync(mode, "utf8") === "lose-ack") {
      writeFileSync(mode, "normal");
      process.exit(0);
    }
    reply({ turn: { id } });
    notify("turn/started", { threadId: p.threadId, turn: { id } });
    setTimeout(() => {
      notify("item/agentMessage/delta", {
        threadId: p.threadId,
        turnId: id,
        itemId: `answer-${id}`,
        delta: "SEED_TASK_OK",
      });
      notify("turn/completed", { threadId: p.threadId, turn: { id, status: "completed" } });
    }, 40);
  } else reply({});
}
