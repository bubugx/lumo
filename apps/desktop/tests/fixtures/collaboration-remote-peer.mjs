// Controlled model peer for the real two-instance relay/store/native journey.
import { createInterface } from "node:readline";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const event = (method, params) => emit({ jsonrpc: "2.0", method, params });
const directive = (value) => `<lumo-team>${JSON.stringify(value)}</lumo-team>`;
let current = 0;
let stopped = false;
for await (const line of createInterface({ input: process.stdin })) {
  const value = JSON.parse(line);
  const reply = (result) => emit({ jsonrpc: "2.0", id: value.id, result });
  if (value.method === "initialize") reply({ capabilities: {} });
  else if (value.method === "account/read") reply({ account: { planType: "qa-fixture" } });
  else if (value.method === "config/read") reply({ config: {} });
  else if (["thread/start", "thread/resume"].includes(value.method))
    reply({ thread: { id: `remote-fixture-${process.pid}` } });
  else if (value.method === "turn/interrupt") {
    stopped = true;
    reply({});
  } else if (value.method === "turn/start") {
    const turnId = `remote-fixture-turn-${++current}`;
    const prompt = value.params.input.map((item) => item.text || "").join("\n");
    const phase = prompt.match(/你的阶段：([a-z]+)/)?.[1] || "work";
    const side = process.env.LUMO_REMOTE_QA_SIDE;
    appendFileSync(
      process.env.LUMO_REMOTE_QA_LOG,
      JSON.stringify({ side, phase, cwd: process.cwd(), at: Date.now() }) + "\n",
    );
    reply({ turn: { id: turnId } });
    event("turn/started", { turn: { id: turnId } });
    let text;
    if (side === "remote") {
      writeFileSync(
        join(process.cwd(), "remote.json"),
        JSON.stringify({ source: "remote-isolated", total: 42 }) + "\n",
      );
      text = "远端工作副本已生成 remote.json，实际读取核对 total=42。";
    } else if (phase === "plan")
      text = directive({
        state: "continue",
        workflow: {
          kind: "general",
          complexity: "standard",
          brief: "使用已启用的远端电脑生成精确JSON并取回版本化成果，独立复核组合版本。",
          managerId: "architect",
          reviewerId: "reviewer",
          reason: "父任务调度远端，独立质量员复核实际组合文件",
        },
        requirements: [
          {
            id: "req-remote",
            description: "远端隔离写入 remote.json 并取回，内容是source=remote-isolated,total=42",
            taskIds: ["remote-parent"],
          },
        ],
        tasks: [
          {
            id: "remote-parent",
            roleId: "worker",
            title: "远端代码成果取回",
            instruction: "PARENT_REMOTE_TASK",
            access: "write",
            paths: ["remote.json"],
            dependsOn: [],
          },
        ],
        artifacts: [],
      });
    else if (phase === "work") {
      while (!existsSync(process.env.LUMO_REMOTE_QA_RELEASE) && !stopped)
        await new Promise((done) => setTimeout(done, 50));
      text = "真实远端回执和成果清单已取回，交给宿主准备组合版本。";
    } else if (phase === "coordinate")
      text = directive({ state: "continue", tasks: [], artifacts: [] });
    else if (phase === "review") {
      const data = JSON.parse(readFileSync(join(process.cwd(), "remote.json"), "utf8"));
      if (data.source !== "remote-isolated" || data.total !== 42)
        throw Error("Combined artifact does not match remote immutable output");
      const snapshot = prompt.match(/当前复核快照：([a-f0-9]+)/)?.[1];
      if (!snapshot) throw Error("Missing exact review snapshot");
      text =
        "已独立读取组合工作副本 remote.json 并解析校验。" +
        directive({
          state: "complete",
          tasks: [],
          review: {
            snapshot,
            verdict: "pass",
            evidence: ["JSON.parse remote.json: source=remote-isolated,total=42"],
            checks: [
              { requirementId: "req-remote", passed: true, evidence: "真实组合文件JSON精确匹配" },
            ],
          },
        });
    } else if (phase === "deliver")
      text =
        "交付 remote.json，远端隔离执行、成果取回与独立组合复核均完成。" +
        directive({
          state: "complete",
          tasks: [],
          artifacts: [
            {
              path: "remote.json",
              title: "远端JSON成果",
              summary: "source=remote-isolated,total=42",
            },
          ],
        });
    else throw Error(`Unexpected phase ${phase}`);
    event("item/agentMessage/delta", { itemId: `answer-${current}`, turnId, delta: text });
    event("turn/completed", { turn: { id: turnId, status: stopped ? "cancelled" : "completed" } });
  } else if (value.id != null) reply({});
}
