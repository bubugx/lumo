import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import assert from "node:assert/strict";

/** Only lengths/types leave the local snapshot. Never load its text into a page. */
export async function verifyLocalShapePerformance(page, output, phase) {
  const local = JSON.parse(await readFile(resolve(homedir(), ".lumo/workspace.json"), "utf8"));
  const shape = local.sessions
    .map((s) => ({
      messages: s.messages.map((m) => ({
        role: m.role,
        blocks: m.blocks.map((b) => ({ type: b.type, length: b.text.length })),
      })),
    }))
    .sort(
      (a, b) =>
        b.messages.reduce((n, m) => n + m.blocks.reduce((v, b) => v + b.length, 0), 0) -
        a.messages.reduce((n, m) => n + m.blocks.reduce((v, b) => v + b.length, 0), 0),
    )
    .slice(0, 2);
  await page.evaluate((shape) => {
    const h = window.__qa.hub,
      base = h.getState().sessions[0];
    const sessions = shape.map((s, i) => ({
      ...base,
      id: "shape-" + i,
      name: "重日志会话 " + i,
      status: "completed",
      messages: s.messages.map((m, j) => ({
        id: `shape-${i}-${j}`,
        role: m.role,
        name: m.role === "user" ? "用户" : "Agent",
        time: j + 1,
        status: "completed",
        runId: m.role === "assistant" ? `shape-run-${i}-${j}` : undefined,
        blocks: m.blocks.map((b, k) => ({
          id: `shape-${i}-${j}-${k}`,
          type: b.type,
          status: "completed",
          title: b.type === "tool" ? "commandExecution" : undefined,
          text:
            b.type === "tool"
              ? JSON.stringify({
                  aggregatedOutput: "x".repeat(b.length),
                  command: "synthetic verify",
                  type: "commandExecution",
                })
              : "合成历史正文。\n\n".repeat(Math.min(100, Math.max(1, Math.ceil(b.length / 12)))),
        })),
      })),
    }));
    h.setState({ sessions: [base, ...sessions], tool: null, sidebarCollapsed: false });
  }, shape);
  await page.waitForTimeout(250);
  const client = await page.context().newCDPSession(page);
  const cpuRate = Number(process.env.LUMO_LOCAL_CPU || 1);
  await client.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
  await client.send("Profiler.enable");
  await client.send("Profiler.start");
  const switches = [];
  for (const i of [0, 1, 0]) {
    await page.evaluate((i) => {
      window.__shapePaint = undefined;
      document.addEventListener(
        "click",
        () => {
          const begin = performance.now();
          const observer = new MutationObserver(() => {
            if (
              !document.querySelector(
                `#message-shape-${i}-${window.__qa.hub.getState().sessions.find((s) => s.id === "shape-" + i).messages.length - 1}`,
              )
            )
              return;
            observer.disconnect();
            requestAnimationFrame(() =>
              requestAnimationFrame(() => (window.__shapePaint = performance.now() - begin)),
            );
          });
          observer.observe(document.querySelector(".conversation-scroll"), {
            subtree: true,
            childList: true,
          });
        },
        { once: true, capture: true },
      );
    }, i);
    const start = performance.now();
    await page.getByRole("button", { name: "重日志会话 " + i, exact: true }).click();
    await page.waitForFunction(() => window.__shapePaint !== undefined);
    switches.push({
      endToEndMs: performance.now() - start,
      clickToPaintMs: await page.evaluate(() => window.__shapePaint),
    });
  }
  const { profile } = await client.send("Profiler.stop");
  await writeFile(resolve(output, `local-shape-${phase}.cpuprofile`), JSON.stringify(profile));
  const report = {
    phase,
    cpuRate,
    shape: shape.map((s) => ({
      messages: s.messages.length,
      blocks: s.messages.reduce((n, m) => n + m.blocks.length, 0),
      characters: s.messages.reduce((n, m) => n + m.blocks.reduce((v, b) => v + b.length, 0), 0),
    })),
    switches,
  };
  await writeFile(resolve(output, `local-shape-${phase}.json`), JSON.stringify(report, null, 2));
  console.log("LOCAL_SHAPE_PERFORMANCE", JSON.stringify(report));
  if (phase === "after")
    assert(
      Math.max(...switches.map((s) => s.clickToPaintMs)) < 500,
      "heavy tool logs must not block switching for a second",
    );
}
