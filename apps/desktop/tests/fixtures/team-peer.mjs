// Actual stdio fixture for the host team scheduler; no remote model requests.
import { createInterface } from "node:readline";
import { visualWork } from "./team-visual-work.mjs";
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
const log = (value) =>
  appendFileSync(
    process.env.LUMO_QA_TEAM_LOG,
    JSON.stringify({ ...value, pid: process.pid, at: Date.now() }) + "\n",
  );
let turn = 0,
  active,
  timer,
  caseName,
  task,
  executionRoot = process.cwd(),
  toolServer;
async function verifyRecall() {
  if (!toolServer) throw Error("Missing host tool gateway");
  const child = spawn(toolServer.command, toolServer.args, {
    env: { ...process.env, ...toolServer.env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let next = 0;
  const pending = new Map();
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const value = JSON.parse(line);
    const waiter = pending.get(value.id);
    if (waiter) {
      pending.delete(value.id);
      waiter(value);
    }
  });
  const rpc = (name, args) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("context RPC timeout"));
      }, 15000);
      pending.set(id, (value) => {
        clearTimeout(timer);
        if (value.result?.isError) reject(Error(JSON.stringify(value.result)));
        else resolve(JSON.parse(value.result.content[0].text));
      });
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }) + "\n",
      );
    });
  try {
    const search = await rpc("tools_search", { query: "team_context" });
    if (!search.modules.some((m) => m.module === "team_context"))
      throw Error("Context module undiscoverable");
    await rpc("tools_load", { module: "team_context" });
    const found = await rpc("tools_read", {
      module: "team_context",
      tool: "team_context_search",
      arguments: { query: "RECALL_ONLY_CONTRACT" },
    });
    const record = found.records.find((r) => r.kind === "history");
    if (!record) throw Error("Shared contract missing");
    const page = await rpc("tools_read", {
      module: "team_context",
      tool: "team_context_read",
      arguments: { id: record.id },
    });
    if (!page.text.includes("RECALL_ONLY_CONTRACT")) throw Error("Wrong shared record");
    log({ kind: "context-recall", verified: true, recordId: record.id, revision: page.revision });
  } finally {
    lines.close();
    child.kill();
  }
}
const directive = (tasks = [], state = "continue") =>
  `<lumo-team>${JSON.stringify({ state, tasks, workflow: { kind: caseName === "visual" ? "development" : "general", complexity: caseName === "simpletext" ? "simple" : "standard", brief: "按用户原始目标完成交付，尊重文件边界和依赖，所有结论以真实验证为准。", managerId: "role0", reviewerId: "role3", reason: "产品统筹，另一个成员独立核验" }, requirements: tasks.map((task) => ({ id: "req-" + task.id, description: task.instruction, taskIds: [task.id] })) })}</lumo-team>`;
const work = (id, role, access, paths, dependsOn, instruction) => ({
  id,
  roleId: role,
  title: id,
  instruction,
  access,
  paths,
  dependsOn,
});
log({ kind: "spawn" });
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
    case "thread/resume":
      toolServer = value.params.config?.mcp_servers?.lumo_tools;
      executionRoot = value.params.cwd || process.cwd();
      reply({ thread: { id: "team-thread-" + process.pid } });
      break;
    case "turn/start": {
      const prompt = value.params.input.map((item) => item.text || "").join("\n");
      caseName = [...prompt.matchAll(/CASE:([a-z]+)/g)].at(-1)?.[1] || "normal";
      const assigned = prompt.match(/本次要求：([^\n]+)/)?.[1] || prompt;
      const phase = prompt.match(/你的阶段：([a-z]+)/)?.[1];
      task =
        phase && phase !== "work"
          ? phase
          : prompt.includes("职责：作为协调者拆分任务")
            ? "plan"
            : prompt.includes("职责：作为协调者复核")
              ? "review"
              : [...assigned.matchAll(/TEAM_TASK_([A-Z]+)/g)].at(-1)?.[1] || "CRASH";
      const first = !readFileSync(process.env.LUMO_QA_TEAM_LOG, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((s) => JSON.parse(s))
        .some((e) => e.kind === "turn" && e.caseName === caseName && e.task === task);
      turn++;
      active = "turn-" + turn;
      log({ kind: "turn", caseName, task, prompt });
      reply({ turn: { id: active } });
      notify("turn/started", { turn: { id: active } });
      notify("item/agentMessage/delta", {
        itemId: "answer-" + turn,
        turnId: active,
        delta: "TEAM_BEGIN_" + caseName + "_" + task + "\n",
      });
      let text = "",
        delay = 80,
        status = "completed";
      const textAcceptance = ["simpletext", "standardtext"].includes(caseName);
      const baselineAnswer = () =>
        `已核对 notes.md，第 1 行为 ${readFileSync(join(executionRoot, "notes.md"), "utf8").trim()}。`;
      if (process.env.LUMO_QA_ROLE_CONTEXT === "1" && caseName === "normal" && task === "C")
        await verifyRecall();
      if (caseName === "visual" && task === "plan") {
        const stage = (id, role, tag, deps, paths, marker) => ({
          ...work(id, role, "write", paths, deps, "TEAM_TASK_" + marker),
          stage: tag,
        });
        text = directive([
          stage(
            "design",
            "role1",
            "visual_design",
            [],
            ["visual-design.json", "visual-design.svg"],
            "DESIGN",
          ),
          stage("contract", "role0", "technical_review", ["design"], ["contract.md"], "CONTRACT"),
          stage(
            "ui",
            "role2",
            "ui_implementation",
            ["contract"],
            ["visual-index.html", "VISUAL-RUN.md"],
            "UI",
          ),
          stage(
            "visual",
            "role1",
            "visual_review",
            ["ui"],
            ["visual-report.json", "visual-desktop.png", "visual-mobile.png"],
            "VISUAL",
          ),
        ]);
      } else if (caseName === "visual" && ["DESIGN", "CONTRACT", "UI", "VISUAL"].includes(task)) {
        text = await visualWork(task, prompt, process.env.LUMO_QA_TEAM_PROJECT);
      } else if (caseName === "visual" && task === "deliver") {
        text =
          "<lumo-team>" +
          JSON.stringify({
            state: "complete",
            tasks: [],
            artifacts: [
              {
                path: "visual-index.html",
                title: "Actual interface",
                summary: "Saved design baseline implemented and browser verified",
              },
              {
                path: "VISUAL-RUN.md",
                title: "Run instructions",
                summary: "Actual entry and design source",
              },
            ],
          }) +
          "</lumo-team>";
      } else if (task === "plan") {
        // A provider may abandon a partially streamed control block, then publish
        // a corrected final item. The scheduler must not retry the old draft.
        if (caseName === "normal")
          notify("item/agentMessage/delta", {
            itemId: "answer-" + turn,
            turnId: active,
            delta: '<lumo-team>{"requirements":[{\n',
          });
        if (caseName === "partial" && first) {
          text = directive([], "complete");
        } else if (textAcceptance) {
          text = directive([work("inspect", "role0", "read", [], [], "TEAM_TASK_INSPECT")]);
        } else if (caseName === "crash") {
          text = directive([
            work("read-after-restart", "role1", "read", [], [], "TEAM_TASK_CRASH"),
          ]);
        } else if (caseName === "goal" || caseName === "loop") {
          text = directive([work("check", "role1", "read", [], [], "TEAM_TASK_CHECK")]);
        } else if (caseName === "guide" || caseName === "preparing" || caseName === "pointed") {
          const guided = prompt.includes("补充后按新要求执行");
          text = directive(
            guided
              ? [work("guided", "role2", "read", [], [], "TEAM_TASK_GUIDED")]
              : [
                  work("hold", "role1", "write", [], [], "TEAM_TASK_HOLD"),
                  work("obsolete", "role2", "write", [], ["hold"], "TEAM_TASK_OBSOLETE"),
                ],
          );
        } else {
          text = directive([
            work("a", "role1", "write", ["a.md"], [], "TEAM_TASK_A"),
            work("b", "role2", "write", ["b.md"], [], "TEAM_TASK_B"),
            work("c", "role3", "read", [], ["a", "b"], "TEAM_TASK_C"),
          ]);
        }
      } else if (task === "coordinate") {
        const proposals = JSON.parse(prompt.match(/待处理建议：([^\n]+)/)?.[1] || "[]");
        text = directive(proposals.flatMap((p) => p.suggestedTasks || []));
      } else if (task === "deliver") {
        text = textAcceptance
          ? `${baselineAnswer()}\n${directive([], "complete")}`
          : directive([], "complete");
      } else if (task === "review") {
        const snapshot = prompt.match(/当前复核快照：([a-f0-9]+)/)?.[1];
        const count = readFileSync(process.env.LUMO_QA_TEAM_LOG, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((s) => JSON.parse(s))
          .filter(
            (e) => e.kind === "turn" && e.caseName === caseName && e.task === "review",
          ).length;
        const correction = (caseName === "correction" && count === 1) || caseName === "bounded";
        // Alternate failed checks to exercise the overall limit, separately
        // from the host's earlier stop for repeatedly failing the same checks.
        const repairId = caseName === "bounded" && count % 2 === 0 ? "b" : "a";
        const repairPath = repairId + ".md";
        const tasks = correction
          ? [
              work(
                "fix-" + count,
                repairId === "a" ? "role1" : "role2",
                "write",
                [repairPath],
                [],
                "TEAM_TASK_FIX " + repairPath,
              ),
            ]
          : [];
        const requirements = JSON.parse(prompt.match(/当前验收清单：([^\n]+)/)?.[1] || "[]");
        if (textAcceptance && !prompt.includes(baselineAnswer()))
          throw Error("Review did not receive the checked text result");
        if (
          caseName === "correction" &&
          count > 1 &&
          !readFileSync(join(executionRoot, "a.md"), "utf8").includes("correction fix")
        )
          throw Error("Re-review did not receive the repaired file");
        if (caseName === "partial" && count === 1) requirements.pop();
        text =
          "<lumo-team>" +
          JSON.stringify({
            state: correction ? "continue" : "complete",
            tasks,
            review: {
              snapshot,
              verdict: correction ? "changes_requested" : "pass",
              evidence: [
                correction
                  ? `已检查 ${repairPath}，发现交付与验收要求不符，需要修正`
                  : textAcceptance
                    ? baselineAnswer()
                    : "已读取项目实际文件并核对依赖执行结果",
              ],
              checks: requirements.map((r) => ({
                requirementId: r.id,
                passed: !correction || r.id !== "req-" + repairId,
                evidence: "已逐项核对实际文件和结果",
              })),
            },
          }) +
          "</lumo-team>";
      } else if (textAcceptance && task === "INSPECT") {
        text = baselineAnswer();
      } else if (task === "FIX") {
        const path = assigned.match(/TEAM_TASK_FIX ([ab]\.md)/)?.[1];
        if (!path) throw Error("Repair is missing its declared file");
        appendFileSync(join(executionRoot, path), `${caseName} fix\n`);
        text = `已修正 ${path}。\n${directive([])}`;
      } else if (task === "HOLD") {
        delay = 2200;
        text = directive([work("old-directive", "role2", "read", [], [], "TEAM_TASK_OBSOLETE")]);
      } else if (task === "DIRECT") {
        text = directive([work("uninvited", "role3", "read", [], [], "TEAM_TASK_UNINVITED")]);
      } else if (task === "CRASH" && first) {
        if (caseName === "crashwrite")
          writeFileSync(join(executionRoot, "interrupted.md"), "Preserve uncommitted work.\n");
        break;
      } else {
        text = directive([], "complete");
        if (task === "A" || task === "B") {
          const name = task === "A" ? "a.md" : "b.md";
          setTimeout(
            () => writeFileSync(join(executionRoot, name), `# ${caseName} ${task}\n`),
            150,
          );
          delay = task === "A" ? 1700 : 2500;
          if (caseName === "failure" && first) {
            if (task === "A") {
              delay = 850;
              status = "failed";
            } else {
              delay = 10000;
            }
          }
        }
        if (
          task === "C" &&
          (!existsSync(join(executionRoot, "a.md")) || !existsSync(join(executionRoot, "b.md")))
        )
          status = "failed";
      }
      if (task === "plan" && ["formatplan", "formatxml", "formatjson"].includes(caseName)) {
        const plan = JSON.parse(text.slice("<lumo-team>".length, -"</lumo-team>".length));
        delete plan.state;
        text =
          caseName === "formatplan"
            ? "<lumo-plan>" + JSON.stringify(plan) + "</lumo-plan>"
            : caseName === "formatjson"
              ? "```json\n" + JSON.stringify(plan) + "\n```"
              : Object.entries(plan)
                  .map(([k, v]) => "<" + k + ">" + JSON.stringify(v) + "</" + k + ">")
                  .join("");
      }
      timer = setTimeout(() => {
        notify("item/agentMessage/delta", {
          itemId: (caseName === "normal" && task === "plan" ? "final-" : "answer-") + turn,
          turnId: active,
          delta: "TEAM_RESULT_" + caseName + "_" + task + "\n" + text,
        });
        log({ kind: "done", caseName, task, status });
        notify("turn/completed", { turn: { id: active, status } });
      }, delay);
      break;
    }
    case "turn/steer": {
      log({ kind: "steer", caseName, task });
      reply({ turnId: active });
      if (task === "HOLD") {
        clearTimeout(timer);
        writeFileSync(
          join(executionRoot, "partial-handoff.md"),
          "Saved partial output; verification still pending.",
        );
        notify("item/agentMessage/delta", {
          itemId: "answer-" + turn,
          turnId: active,
          delta:
            "已保存 partial-handoff.md；仍未完成验收 <lumo-checkpoint>partial</lumo-checkpoint>",
        });
        log({ kind: "done", caseName, task, status: "completed", checkpoint: true });
        notify("turn/completed", { turn: { id: active, status: "completed" } });
      }
      break;
    }
    case "turn/interrupt":
      clearTimeout(timer);
      log({ kind: "interrupt", caseName, task });
      reply({});
      if (active) notify("turn/completed", { turn: { id: active, status: "cancelled" } });
      break;
    default:
      if (value.id != null) reply({});
  }
}
