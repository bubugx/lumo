// Controlled Codex app-server peer for the task board's native integration QA.
// It is a real child process. It never starts a model client or reads credentials.
import { createInterface } from "node:readline";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureCurrentPrompt } from "./fixture-current-prompt.mjs";

if (process.argv.includes("--version")) {
  console.log("task-board-fixture 1.0");
  process.exit(0);
}

const logPath = process.env.LUMO_QA_BOARD_LOG;
const project = process.env.LUMO_QA_BOARD_PROJECT;
if (!logPath || !project) throw Error("Task board fixture requires an isolated log and project");
const root = resolve(project);
mkdirSync(root, { recursive: true });
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const log = (value) =>
  appendFileSync(logPath, JSON.stringify({ ...value, pid: process.pid, at: Date.now() }) + "\n");
let sequence = 0;
let thread = "board-thread-" + process.pid;
let active;
let timer;
let serverRequest;

function text(message) {
  notify("item/agentMessage/delta", {
    itemId: active.item,
    turnId: active.id,
    delta: message,
  });
}

function finish(status = "completed") {
  if (!active) return;
  clearTimeout(timer);
  text("\nBOARD_RESULT_" + active.mode);
  writeFileSync(
    join(root, "task-board-delivery.md"),
    `# Task board QA delivery\n\n${active.mode}\n${active.prompt}\n`,
  );
  text("\n\n[查看隔离交付文档](" + join(root, "task-board-delivery.md") + ")");
  notify("turn/completed", { turn: { id: active.id, status } });
  log({ kind: "finished", turn: active.id, mode: active.mode, status });
  active = undefined;
}

log({ kind: "spawn" });
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  const reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  if (serverRequest && value.id === serverRequest.id && !value.method) {
    const request = serverRequest;
    serverRequest = undefined;
    log({ kind: request.kind, result: value.result, turn: active?.id });
    if (!active) continue;
    if (request.kind === "approval") {
      const accepted = ["accept", "acceptForSession"].includes(value.result?.decision);
      text(accepted ? "\nBOARD_APPROVAL_ACCEPTED" : "\nBOARD_APPROVAL_DENIED");
      if (accepted) writeFileSync(join(root, "approval-evidence.txt"), "approved in task board\n");
    } else {
      const answer = value.result?.answers?.scope?.answers?.join(" / ") || "missing answer";
      text("\nBOARD_QUESTION_ANSWER:" + answer);
    }
    timer = setTimeout(() => finish(), 350);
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
      reply({ config: { model: "board-fixture" } });
      break;
    case "model/list":
      reply({
        data: [{ model: "board-fixture", displayName: "Codex 默认模型", isDefault: true }],
      });
      break;
    case "thread/start":
    case "thread/resume":
      thread = value.params?.threadId || "board-thread-" + process.pid + "-" + ++sequence;
      log({
        kind: value.method,
        additionalRoots: value.params?.config?.sandbox_workspace_write?.writable_roots,
        instructions: value.params?.developerInstructions,
        thread,
        selectedSkill: !!value.params?.developerInstructions?.includes(
          "TASK_COMPOSER_SKILL_CONTENT",
        ),
        selectedMcp: !!value.params?.config?.mcp_servers?.["task-composer-qa"],
        sharedSkill: !!value.params?.developerInstructions?.includes("TASK_FIXES_SHARED_SKILL"),
      });
      reply({ thread: { id: thread } });
      break;
    case "turn/start": {
      clearTimeout(timer);
      const prompt = (value.params.input || []).map((item) => item.text || "").join("\n");
      if (prompt.includes('"conversationName"') && prompt.includes('"selectedMessage"')) {
        const id = "summary-" + ++sequence;
        reply({ turn: { id } });
        log({ kind: "summary", prompt, thread });
        notify("turn/started", { threadId: thread, turn: { id } });
        const source = JSON.parse(prompt);
        const slow = process.env.LUMO_QA_SLOW_SUMMARIES === "1";
        const name = String(source.conversationName);
        const draft = {
          title: slow ? "整理" + name : "完善登录页面的错误提示",
          instruction:
            "根据会话完善手机号、密码与网络异常的错误提示，保留已有成果，检查键盘操作和浅色、深色界面。" +
            (slow ? name : ""),
        };
        const summaryThread = thread;
        setTimeout(
          () => {
            notify("item/agentMessage/delta", {
              threadId: summaryThread,
              itemId: id + "-answer",
              turnId: id,
              delta: name.includes("SUMMARY_INVALID") ? "invalid output" : JSON.stringify(draft),
            });
            notify("turn/completed", {
              threadId: summaryThread,
              turn: { id, status: "completed" },
            });
          },
          slow ? 3500 : 450,
        );
        break;
      }
      const requested = [
        ...fixtureCurrentPrompt(prompt).matchAll(
          /BOARD_(APPROVAL|QUESTION|HOLD|REVIEW|QUICK|RELEASE)/g,
        ),
      ].at(-1)?.[1];
      const mode = requested === "RELEASE" ? "QUICK" : requested || "QUICK";
      const id = "board-turn-" + process.pid + "-" + ++sequence;
      active = { id, item: id + "-answer", mode, prompt };
      log({ kind: "turn", turn: id, mode, prompt, thread, input: value.params.input });
      reply({ turn: { id } });
      notify("turn/started", { turn: { id } });
      text("BOARD_STREAM_" + mode);
      if (mode === "APPROVAL" || mode === "QUESTION") {
        serverRequest = {
          id: 9900 + sequence,
          kind: mode === "APPROVAL" ? "approval" : "question",
        };
        send({
          jsonrpc: "2.0",
          id: serverRequest.id,
          method:
            mode === "APPROVAL"
              ? "item/commandExecution/requestApproval"
              : "item/tool/requestUserInput",
          params:
            mode === "APPROVAL"
              ? {
                  threadId: thread,
                  turnId: id,
                  itemId: "board-approval",
                  reason: "任务看板隔离验收：允许后写入测试项目中的证据文件",
                  command: "write approval-evidence.txt in isolated QA project",
                  cwd: root,
                }
              : {
                  threadId: thread,
                  turnId: id,
                  itemId: "board-question",
                  questions: [
                    {
                      id: "scope",
                      header: "验证范围",
                      question: "这次需要验证哪个范围？",
                      options: [{ label: "仅当前项目", description: "只处理隔离验收项目" }],
                    },
                  ],
                },
        });
      } else if (mode !== "HOLD") timer = setTimeout(() => finish(), 700);
      break;
    }
    case "turn/steer": {
      const message = (value.params.input || []).map((item) => item.text || "").join("\n");
      log({ kind: "steer", message, turn: active?.id, thread: value.params.threadId });
      if (!active || value.params.expectedTurnId !== active.id) {
        send({
          jsonrpc: "2.0",
          id: value.id,
          error: { code: -32602, message: "No matching active QA turn" },
        });
        break;
      }
      reply({ turnId: active.id });
      text("\nBOARD_STEER_RECEIVED:" + message);
      timer = setTimeout(() => finish(), 350);
      break;
    }
    case "turn/interrupt":
      reply({});
      log({ kind: "interrupt", turn: active?.id });
      finish("cancelled");
      break;
    default:
      if (value.id != null && value.method) reply({});
  }
}
