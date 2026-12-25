import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function verifyConversationSwitchStability(page, output, phase) {
  await page.evaluate(() => {
    const hub = window.__qa.hub,
      base = hub.getState().sessions[0];
    const sessions = Array.from({ length: 3 }, (_, i) => ({
      ...base,
      id: "stable-" + i,
      name: "稳定切换 " + i,
      status: "completed",
      messages: Array.from({ length: 60 }, (_, j) => ({
        id: `stable-${i}-${j}`,
        role: j % 2 ? "assistant" : "user",
        name: j % 2 ? "Agent" : "你",
        agentId: "codex",
        status: "completed",
        time: j + 1,
        runId: j % 2 ? `stable-run-${i}-${j}` : undefined,
        blocks: [
          {
            id: `stable-text-${i}-${j}`,
            type: "text",
            text:
              j % 2
                ? `### 会话 ${i} 结果 ${j}\n\n` +
                  "保留历史，切换后应稳定停留在最新回复。\n\n".repeat(5) +
                  "| 检查 | 结果 |\n| --- | --- |\n| 稳定 | 完成 |\n\n" +
                  (j === 59
                    ? "[交付 A](report-a.md) [交付 B](report-b.md) [交付 C](report-c.md)"
                    : "")
                : "请检查项目",
          },
        ],
      })),
    }));
    hub.setState({
      sessions: [base, ...sessions],
      activeSession: base.id,
      page: "workbench",
      tool: null,
    });
  });
  const projectChats = page.getByRole("region", { name: "项目 A 的会话", exact: true });
  for (const i of [0, 1, 2]) {
    await projectChats.getByRole("button", { name: "稳定切换 " + i, exact: true }).click();
    await page.locator(`#message-stable-${i}-59 .message-artifact-card`).first().waitFor();
    await page.waitForTimeout(300);
  }
  const reports = [];
  for (const i of [0, 1, 0, 2]) {
    await page.evaluate((i) => {
      window.__switchFrames = [];
      document.addEventListener(
        "click",
        () => {
          const started = performance.now();
          const sample = () => {
            const message = document.getElementById(`message-stable-${i}-59`),
              el = document.querySelector(".conversation-scroll");
            if (message)
              window.__switchFrames.push({
                ms: performance.now() - started,
                gap: el.scrollHeight - el.clientHeight - el.scrollTop,
                bottom: message.getBoundingClientRect().bottom,
                artifacts: message.querySelectorAll(".message-artifact-card").length,
              });
            if (performance.now() - started < 400) requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        },
        { capture: true, once: true },
      );
    }, i);
    await projectChats.getByRole("button", { name: "稳定切换 " + i, exact: true }).click();
    await page.waitForTimeout(500);
    const frames = await page.evaluate(() => window.__switchFrames);
    reports.push({ session: i, frames });
  }
  await writeFile(
    resolve(output, `switch-stability-${phase}.json`),
    JSON.stringify(reports, null, 2),
  );
  console.log(
    "SWITCH_STABILITY",
    JSON.stringify(
      reports.map((r) => ({
        session: r.session,
        minArtifacts: Math.min(...r.frames.map((f) => f.artifacts)),
        maxGap: Math.max(...r.frames.map((f) => f.gap)),
        bottomMovement:
          Math.max(...r.frames.map((f) => f.bottom)) - Math.min(...r.frames.map((f) => f.bottom)),
      })),
    ),
  );
  if (phase === "after")
    for (const { frames } of reports) {
      assert(frames.length > 5);
      assert(
        frames.every((f) => f.artifacts === 3),
        "warm switch must retain artifact cards from its first frame",
      );
      assert(
        Math.max(...frames.map((f) => Math.abs(f.gap))) < 3,
        "switch must stay at the bottom through every sampled frame",
      );
      assert(
        Math.max(...frames.map((f) => f.bottom)) - Math.min(...frames.map((f) => f.bottom)) < 3,
        "last message must not bounce after switching",
      );
    }
}
