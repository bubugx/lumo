// A real Codex protocol child for isolated multi-directory project acceptance.
import { createInterface } from "node:readline";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv.includes("--version")) {
  console.log("projects-qa 1.0");
  process.exit(0);
}
const log = (value) =>
  appendFileSync(
    process.env.LUMO_PROJECTS_QA_LOG,
    JSON.stringify({ ...value, pid: process.pid, at: Date.now() }) + "\n",
  );
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const notify = (method, params) => send({ jsonrpc: "2.0", method, params });
let roots = [];
let thread = "projects-" + process.pid;
let sequence = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  const reply = (result) => send({ jsonrpc: "2.0", id: value.id, result });
  switch (value.method) {
    case "initialize":
      reply({ capabilities: {} });
      break;
    case "account/read":
      reply({ account: { type: "apiKey" } });
      break;
    case "config/read":
      reply({ config: { model: "projects-qa" } });
      break;
    case "model/list":
      reply({ data: [{ model: "projects-qa", displayName: "项目验收", isDefault: true }] });
      break;
    case "thread/start":
    case "thread/resume":
      roots = [
        ...new Set([
          value.params.cwd,
          ...(value.params.config?.sandbox_workspace_write?.writable_roots || []),
        ]),
      ];
      thread = value.params.threadId || thread;
      log({ kind: value.method, roots, cwd: value.params.cwd });
      reply({ thread: { id: thread } });
      break;
    case "turn/start": {
      const prompt = value.params.input.map((part) => part.text || "").join("\n");
      const id = "project-turn-" + ++sequence;
      reply({ turn: { id } });
      notify("turn/started", { threadId: thread, turn: { id } });
      const inspected = roots.filter((root) => existsSync(join(root, "seed.txt")));
      for (const root of inspected) {
        const seed = readFileSync(join(root, "seed.txt"), "utf8");
        writeFileSync(join(root, "project-proof.txt"), seed + "\nPROJECTS_NATIVE_OK\n");
      }
      const output = prompt.match(/默认保存到 (.+?)。/)?.[1];
      if (!output) throw Error("Missing per-run project output path");
      mkdirSync(output, { recursive: true });
      const artifact = join(output, "project-report.md");
      writeFileSync(artifact, "# Project acceptance\n\n" + JSON.stringify({ roots, inspected }));
      log({ kind: "turn", cwd: process.cwd(), roots, inspected, output });
      setTimeout(
        () => {
          notify("item/agentMessage/delta", {
            itemId: id + "-text",
            turnId: id,
            delta: "PROJECTS_NATIVE_OK\n\n[项目验收记录](" + artifact + ")",
          });
          notify("turn/completed", { turn: { id, status: "completed" } });
          log({ kind: "completed", id });
        },
        prompt.includes("PROJECTS_QA_SLOW") ? 7500 : 180,
      );
      break;
    }
    case "turn/interrupt":
      reply({});
      break;
    default:
      if (value.id != null) reply({});
  }
}
