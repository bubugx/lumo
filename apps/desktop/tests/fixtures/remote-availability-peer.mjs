// Deterministic protocol peer: actual child process, no account/model API.
import { createInterface } from "node:readline";
import { appendFileSync, readFileSync } from "node:fs";
if (process.argv.includes("--version")) {
  console.log("recovery-fixture 1.0");
  process.exit(0);
}
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
let preparation;
let failAfterApproval = false;
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line),
    reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  if (value.id === 990 && !value.method) {
    const text = value.result.answers
      ? "REMOTE_ANSWER:" + value.result.answers.mode.answers[0]
      : value.result.decision === "accept"
        ? "REMOTE_APPROVAL_ACCEPTED"
        : "REMOTE_APPROVAL_DENIED";
    notify("item/agentMessage/delta", { itemId: "answer", delta: text });
    const turn = { id: "recovery-turn", status: "completed" };
    if (failAfterApproval) {
      turn.status = "failed";
      turn.error = { message: "Expected task notification fixture failure" };
    }
    notify("turn/completed", { turn });
    continue;
  }
  switch (value.method) {
    case "initialize":
      reply({ capabilities: {} });
      break;
    case "thread/start":
    case "thread/resume":
      preparation = value.params;
      reply({ thread: { id: "recovery-thread" } });
      break;
    case "turn/start": {
      const prompt = value.params.input.map((item) => item.text || "").join("\n");
      const halted = prompt.includes("HALT_NOW");
      const composer = process.env.LUMO_QA_COMPOSER
        ? {
            expanded: prompt.includes("QA_COMMAND_EXPANDED"),
            skill: preparation?.developerInstructions?.includes("QA_SKILL_EXPLICIT") || false,
            role: preparation?.developerInstructions?.includes("QA_ROLE_IDENTITY") || false,
            mcp: Object.hasOwn(preparation?.config?.mcp_servers || {}, "qa_composer"),
            model: preparation?.model,
            ...(prompt.includes("QA_SESSION_SETTINGS") && {
              effort: value.params.effort,
              approvalPolicy: preparation?.approvalPolicy,
              sandbox: preparation?.sandbox,
            }),
          }
        : undefined;
      if (prompt.includes("QA_UPLOAD_CHECK") || prompt.includes("QA_FILE_CHECK")) {
        const expected = prompt.includes("QA_UPLOAD_CHECK") ? "upload-qa.txt" : "notes.md";
        const path = prompt
          .split("\n")
          .find((line) => line.startsWith("- " + expected + " ["))
          ?.split("]: ")
          .at(-1);
        if (path) composer.attachmentText = readFileSync(path, "utf8");
      }
      if (prompt.includes("QA_HISTORY_CHECK"))
        composer.historyReference =
          prompt.includes("引用的会话片段") && prompt.includes("> /inspect ARGUMENT");
      appendFileSync(process.env.LUMO_QA_RUN_LOG, JSON.stringify({ halted, composer }) + "\n");
      reply({ turn: { id: "recovery-turn" } });
      notify("turn/started", { turn: { id: "recovery-turn" } });
      const delivered = prompt.match(/QA_LINKED_ARTIFACT ([^\n]+)/)?.[1];
      if (!delivered && (prompt.includes("APPROVE_REMOTE") || prompt.includes("ASK_REMOTE"))) {
        const question = prompt.includes("ASK_REMOTE");
        failAfterApproval = prompt.includes("QA_TASK_NOTICE_FAILURE");
        send({
          jsonrpc: "2.0",
          id: 990,
          method: question ? "item/tool/requestUserInput" : "item/commandExecution/requestApproval",
          params: question
            ? {
                questions: [
                  {
                    id: "mode",
                    question: "选择这次任务的执行方式",
                    options: [{ label: "仅验证", description: "不修改项目" }],
                  },
                ],
              }
            : { reason: "验收命令授权", command: "echo REMOTE_APPROVAL" },
        });
        break;
      }
      notify("item/agentMessage/delta", {
        itemId: "answer",
        delta: delivered
          ? `[Delivered report](<${delivered}>)`
          : halted
            ? "RECOVERY_PENDING"
            : prompt.includes("QA_GOAL")
              ? "QA_GOAL_COMPLETE\n<lumo-goal>complete</lumo-goal>"
              : prompt.includes("QA_WORKFLOW_REVIEW")
                ? "Verified workflow delivery\nWORKFLOW_DECISION: PASS"
                : "RECOVERY_COMPLETE",
      });
      notify("thread/tokenUsage/updated", {
        threadId: "recovery-thread",
        tokenUsage: { total: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } },
      });
      if (!halted)
        setTimeout(
          () => notify("turn/completed", { turn: { id: "recovery-turn", status: "completed" } }),
          250,
        );
      break;
    }
    default:
      if (value.id != null) reply({});
  }
}
