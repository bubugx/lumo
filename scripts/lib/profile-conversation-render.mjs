import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import assert from "node:assert/strict";

/** Profile generated tool output with local lengths only, never local text. */
export async function profileConversationRender(page, output) {
  const local = JSON.parse(await readFile(resolve(homedir(), ".lumo/workspace.json"), "utf8"));
  const active = local.sessions.find((s) => s.id === local.activeSession);
  assert.ok(active, "需要活动会话的工作量形状");
  const shape = active.messages.map((m) => ({
    role: m.role,
    blocks: m.blocks.map((b) => ({ type: b.type, length: b.text.length })),
  }));
  await page.evaluate((shape) => {
    const base = window.__qa.hub.getState().sessions[0];
    window.__renderFixture = {
      ...base,
      id: "profile-render",
      status: "completed",
      messages: shape.map((m, i) => ({
        id: "profile-" + i,
        role: m.role,
        name: m.role === "user" ? "用户" : "Agent",
        time: 1,
        status: "completed",
        blocks: m.blocks.map((b, j) => ({
          id: "b-" + i + "-" + j,
          type: b.type,
          title: b.type === "tool" ? "run_command" : undefined,
          status: "completed",
          text:
            b.type === "tool"
              ? JSON.stringify({
                  type: "commandExecution",
                  command: "synthetic command",
                  aggregatedOutput: "x".repeat(b.length),
                })
              : "合成验收消息。",
        })),
      })),
    };
  }, shape);
  const client = await page.context().newCDPSession(page);
  await client.send("Profiler.enable");
  await client.send("Profiler.start");
  const renderMs = await page.evaluate(async () => {
    const start = performance.now();
    window.__qa.hub.setState({
      sessions: [window.__renderFixture],
      activeSession: window.__renderFixture.id,
    });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - start;
  });
  const { profile } = await client.send("Profiler.stop");
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  profile.samples.forEach((id, i) =>
    self.set(id, (self.get(id) || 0) + (profile.timeDeltas[i] || 0)),
  );
  const totals = [...self]
    .map(([id, us]) => ({
      function: nodes.get(id).callFrame.functionName,
      url: nodes.get(id).callFrame.url.split("/").at(-1),
      line: nodes.get(id).callFrame.lineNumber + 1,
      selfMs: us / 1000,
    }))
    .sort((a, b) => b.selfMs - a.selfMs);
  await writeFile(resolve(output, "conversation-render.cpuprofile"), JSON.stringify(profile));
  await writeFile(
    resolve(output, "conversation-render-profile.json"),
    JSON.stringify({ renderMs, totals }, null, 2),
  );
  console.log("RENDER_PROFILE", JSON.stringify({ renderMs, totals: totals.slice(0, 20) }));
}
