// Controlled Codex app-server for real task scheduler QA. No model or network calls.
import { createInterface } from "node:readline";
import { appendFileSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
if (process.argv.includes("--version")) {
  console.log("task-automation-fixture 1.0");
  process.exit(0);
}
const logPath = process.env.LUMO_QA_BOARD_LOG;
if (!logPath) throw Error("An isolated QA log is required");
const log = (value) =>
  appendFileSync(logPath, JSON.stringify({ ...value, pid: process.pid, at: Date.now() }) + "\n");
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
let cwd,
  instructions = "",
  model,
  active,
  timer,
  request,
  n = 0,
  thread;
const text = (delta) =>
  notify("item/agentMessage/delta", { itemId: active.id + "-answer", turnId: active.id, delta });
function finish(marker = "review", status = "completed") {
  if (!active) return;
  clearTimeout(timer);
  const path = join(cwd, "automation-delivery.txt");
  if (status === "completed") {
    writeFileSync(path, active.mode + "\n" + active.prompt);
    text(`\n已保存并核对任务成果。[查看成果](${path})\n<lumo-task>${marker}</lumo-task>`);
  }
  log({ kind: "finished", cwd, turn: active.id, mode: active.mode, marker, status });
  notify("turn/completed", { turn: { id: active.id, status } });
  active = undefined;
}
function approve(index) {
  request = { id: 9000 + ++n, index };
  send({
    jsonrpc: "2.0",
    id: request.id,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: thread,
      turnId: active.id,
      itemId: `operation-${index}`,
      reason: `自动调度验收：确认第 ${index} 项操作`,
      command: `write approval-${index}.txt in this isolated task workspace`,
      cwd,
    },
  });
  log({ kind: "approval-request", index, cwd, turn: active.id });
}
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  const reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  if (request && value.id === request.id && !value.method) {
    const { index } = request;
    request = undefined;
    log({ kind: "approval-response", index, cwd, result: value.result, turn: active?.id });
    if (["accept", "acceptForSession"].includes(value.result?.decision))
      writeFileSync(join(cwd, `approval-${index}.txt`), "approved");
    if (active?.mode === "APPROVAL" && index === 1) timer = setTimeout(() => approve(2), 400);
    else timer = setTimeout(() => finish(), 500);
    continue;
  }
  switch (value.method) {
    case "initialize":
      reply({ capabilities: {} });
      break;
    case "account/read":
      reply({ account: { type: "apiKey", planType: "plus" } });
      break;
    case "config/read":
      reply({ config: { model: "automation-fixture" } });
      break;
    case "model/list":
      reply({
        data: [{ model: "automation-fixture", displayName: "隔离验收模型", isDefault: true }],
      });
      break;
    case "thread/start":
    case "thread/resume":
      cwd = value.params.cwd;
      instructions = value.params.developerInstructions || "";
      model = value.params.model;
      thread = value.params.threadId || "automation-thread-" + process.pid + "-" + ++n;
      mkdirSync(cwd, { recursive: true });
      log({ kind: "thread", cwd, instructions, model, thread });
      reply({ thread: { id: thread } });
      break;
    case "turn/start": {
      const prompt = (value.params.input || []).map((entry) => entry.text || "").join("\n");
      const id = "automation-turn-" + process.pid + "-" + ++n;
      reply({ turn: { id } });
      notify("turn/started", { turn: { id } });
      active = { id, prompt, mode: "QUICK" };
      if (prompt.includes('"roles"') && prompt.includes('"objective"')) {
        const data = JSON.parse(prompt);
        log({ kind: "role-selection", task: data.task, cwd });
        if (data.task.includes("选择期间暂停")) await new Promise((done) => setTimeout(done, 2000));
        text(
          JSON.stringify({
            roleId: data.task.includes("无匹配") ? null : data.roles[0]?.id || null,
            reason: "任务需要文档编写和检查，与候选职责匹配",
          }),
        );
        notify("turn/completed", { turn: { id, status: "completed" } });
        active = undefined;
        break;
      }
      active.mode =
        [
          ...prompt
            .replaceAll("\\_", "_")
            .matchAll(
              /AUTOMATION_(APPROVAL|HOLD|CONTINUE|DEPARTING|SHOWCASE|MULTI_ROUND|BLOCKED|QUICK)/g,
            ),
        ].at(-1)?.[1] || "QUICK";
      log({ kind: "turn", turn: id, prompt, cwd, mode: active.mode, instructions, model });
      text("正在处理自动任务 " + active.mode);
      if (active.mode === "APPROVAL") approve(1);
      else if (active.mode === "HOLD")
        timer = setTimeout(() => finish(), active.prompt.includes("批量") ? 45000 : 9000);
      else if (active.mode === "BLOCKED") timer = setTimeout(() => finish("blocked"), 350);
      else if (active.mode === "DEPARTING") timer = setTimeout(() => finish("continue"), 4000);
      else if (active.mode === "SHOWCASE") timer = setTimeout(() => finish("review"), 6000);
      else if (active.mode === "CONTINUE" || active.mode === "MULTI_ROUND") {
        const mark = join(cwd, "continued.txt");
        const round = existsSync(mark) ? Number(readFileSync(mark, "utf8")) + 1 : 1;
        const rounds = active.mode === "MULTI_ROUND" ? 5 : 2;
        writeFileSync(mark, String(round));
        timer = setTimeout(() => finish(round >= rounds ? "review" : "continue"), 350);
      } else timer = setTimeout(() => finish(), 400);
      break;
    }
    case "turn/interrupt":
      reply({});
      finish("review", "cancelled");
      break;
    default:
      if (value.id != null && value.method) reply({});
  }
}
