import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
export async function verifyHeavyConversationPerformance(page, output, phase) {
  const client = await page.context().newCDPSession(page);
  const cpuRate = Number(process.env.LUMO_PERF_CPU || 4);
  await client.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
  await page.evaluate(() => {
    window.__longTasks = [];
    new PerformanceObserver((list) =>
      window.__longTasks.push(
        ...list.getEntries().map((e) => ({ start: e.startTime, duration: e.duration })),
      ),
    ).observe({ type: "longtask", buffered: true });
    const hub = window.__qa.hub,
      base = hub.getState().sessions[0];
    const section =
      '### 性能验收设计\n\n对话应该保持流畅，可以滚动历史、输入补充并切换项目。**保留完整要求**，对工作状态进行核实。\n\n| 检查项 | 预期结果 |\n| --- | --- |\n| 历史 | 连续呈现 |\n| 输入 | 及时响应 |\n\n```ts\nconst state = { ready: true, active: "conversation" };\n```\n\n';
    const sessions = Array.from({ length: 4 }, (_, i) => ({
      ...base,
      id: "heavy-" + i,
      name: "长会话 " + i,
      status: "completed",
      messages: Array.from({ length: 180 }, (_, j) => ({
        id: `heavy-${i}-${j}`,
        role: j % 2 ? "assistant" : "user",
        name: j % 2 ? "Agent" : "用户",
        agentId: "codex",
        runId: j % 2 ? `heavy-run-${i}-${j}` : undefined,
        time: j + 1,
        status: "completed",
        blocks:
          j % 2
            ? [
                {
                  id: `tool-${i}-${j}`,
                  type: "tool",
                  status: "completed",
                  text: JSON.stringify({
                    type: "commandExecution",
                    command: "synthetic verify",
                    aggregatedOutput: "工具执行输出\n".repeat(3000),
                  }),
                },
                {
                  id: `text-${i}-${j}`,
                  type: "text",
                  text: `会话 ${i} 回复 ${j}\n\n` + section.repeat(22),
                },
              ]
            : [
                {
                  id: `user-${i}-${j}`,
                  type: "text",
                  text: "请检查当前项目的实现，保留完整历史。",
                },
              ],
      })),
    }));
    window.__heavySessions = sessions;
    hub.setState({
      sessions: [base, ...sessions],
      activeSession: base.id,
      tool: null,
      sidebarCollapsed: false,
    });
  });
  await page.waitForTimeout(100);
  await client.send("Profiler.enable");
  await client.send("Profiler.start");
  const switches = [];
  const clickToPaintMs = [];
  const projectChats = page.getByRole("region", { name: "项目 A 的会话", exact: true });
  for (const i of [0, 1, 0, 2]) {
    await page.evaluate((i) => {
      window.__clickPaint = undefined;
      document.addEventListener(
        "click",
        () => {
          const started = performance.now();
          const observer = new MutationObserver(() => {
            if (!document.getElementById(`message-heavy-${i}-179`)) return;
            observer.disconnect();
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                window.__clickPaint = performance.now() - started;
              }),
            );
          });
          observer.observe(document.querySelector(".conversation-scroll").parentElement, {
            childList: true,
            subtree: true,
          });
        },
        { once: true, capture: true },
      );
    }, i);
    const started = performance.now();
    await projectChats.getByRole("button", { name: "长会话 " + i, exact: true }).click();
    await page.locator(`#message-heavy-${i}-179`).waitFor();
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );
    switches.push(performance.now() - started);
    await page.waitForFunction(() => window.__clickPaint !== undefined);
    clickToPaintMs.push(await page.evaluate(() => window.__clickPaint));
    await page.waitForTimeout(160);
  }
  const { profile } = await client.send("Profiler.stop");
  await writeFile(resolve(output, "heavy-" + phase + ".cpuprofile"), JSON.stringify(profile));
  await page.waitForTimeout(600);
  if (phase !== "before") {
    await page.locator("#message-heavy-2-179 .markdown table").first().waitFor();
    assert(
      await page.locator("#message-heavy-2-179 .markdown pre code").count(),
      "worker must finish formatting tables and code",
    );
  }
  const initialDom = await page.locator(".messages > .message").count();
  const input = page.getByRole("textbox", { name: "任务输入", exact: true });
  await input.click();
  await page.evaluate(() => {
    window.__heavyTimer = setInterval(() => {
      const hub = window.__qa.hub;
      hub.setState({
        sessions: hub.getState().sessions.map((s) =>
          s.id === "heavy-2"
            ? {
                ...s,
                messages: s.messages.map((m, i) =>
                  i !== 179
                    ? m
                    : {
                        ...m,
                        blocks: m.blocks.map((b) =>
                          b.type === "text" ? { ...b, text: b.text + " 输出" } : b,
                        ),
                      },
                ),
              }
            : s,
        ),
      });
    }, 100);
  });
  const inputMs = [];
  for (const char of "typing-with-heavy-streaming-history") {
    const start = performance.now();
    await page.keyboard.type(char);
    inputMs.push(performance.now() - start);
  }
  await page.evaluate(() => clearInterval(window.__heavyTimer));
  assert((await input.innerText()).includes("typing-with-heavy-streaming-history"));
  const longTasks = await page.evaluate(() => window.__longTasks);
  const sorted = [...inputMs].sort((a, b) => a - b);
  const report = {
    phase,
    cpuRate,
    switchMs: switches,
    clickToPaintMs,
    inputP95Ms: sorted[Math.floor(sorted.length * 0.95)],
    inputMs,
    initialDom,
    longTasks,
    maxLongTaskMs: Math.max(0, ...longTasks.map((t) => t.duration)),
  };
  await writeFile(resolve(output, "heavy-" + phase + ".json"), JSON.stringify(report, null, 2));
  console.log("HEAVY_CONVERSATION", JSON.stringify(report));
  if (phase !== "before") {
    assert(report.inputP95Ms < 120, "typing under stream must remain responsive");
    assert(report.initialDom <= 60, "opening a chat must not render all history in the background");
    // Cold activation includes module/worker startup and first layout; report it
    // separately instead of confusing it with repeated chat switches.
    assert(switches[0] < 1100, "cold activation must stay within its startup budget");
    assert(
      Math.max(...switches.slice(1)) < 650,
      "warm switches must not wait for full Markdown history",
    );
  }
  await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });
}
