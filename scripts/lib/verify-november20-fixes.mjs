import assert from "node:assert/strict";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";

export async function verifyNovember20Fixes(page, output) {
  const checks = [];
  await page.evaluate(() => {
    const h = window.__qa.hub;
    const text =
      "### 连续输出\n\n```ts\nconst stable = true;\n```\n\n| 项目 | 结果 |\n| --- | --- |\n| 正文 | 保留 |\n\n";
    h.setState({
      tool: null,
      sessions: h.getState().sessions.map((s) => ({
        ...s,
        status: "thinking",
        messages: [
          {
            id: "stream-user",
            role: "user",
            name: "你",
            time: 1,
            blocks: [{ id: "u", type: "text", text: "完成所有原任务" }],
          },
          {
            id: "stream-answer",
            role: "assistant",
            name: "Codex",
            time: 2,
            status: "thinking",
            runId: "stream-run",
            blocks: [{ id: "answer", type: "text", text }],
          },
        ],
      })),
    });
  });
  const reply = page.locator("#message-stream-answer");
  await reply.locator("pre code").waitFor();
  await reply.locator("table").waitFor();
  await page.evaluate(() => {
    window.__stableCode = document.querySelector("#message-stream-answer pre");
    window.__lostCode = false;
    window.__streamSamples = 0;
    window.__streamWatch = setInterval(() => {
      window.__streamSamples++;
      if (!window.__stableCode.isConnected) window.__lostCode = true;
    }, 5);
  });
  for (let i = 0; i < 25; i++) {
    await page.evaluate((i) => {
      const h = window.__qa.hub;
      h.setState({
        sessions: h.getState().sessions.map((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === "stream-answer"
              ? {
                  ...m,
                  blocks: m.blocks.map((b) => ({
                    ...b,
                    text: b.text + (i % 3 === 0 ? "\n\n" : "新增内容 " + i + " "),
                  })),
                }
              : m,
          ),
        })),
      });
    }, i);
    await page.waitForTimeout(55);
  }
  await page.waitForTimeout(250);
  const stability = await page.evaluate(() => {
    clearInterval(window.__streamWatch);
    return { lost: window.__lostCode, samples: window.__streamSamples };
  });
  assert(!stability.lost, "formatted code DOM must remain connected across every append and parse");
  assert.equal(await reply.locator("pre").count(), 1);
  assert.equal(await reply.locator("table").count(), 1);
  assert((await reply.innerText()).includes("新增内容 23"));
  checks.push({ streamingDomStable: true, ...stability });
  await page.screenshot({ path: resolve(output, "nov20-stream-stability.png") });
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      sessions: h.getState().sessions.map((s) => ({
        ...s,
        status: "completed",
        messages: s.messages.map((m) => ({ ...m, status: "completed" })),
      })),
    });
  });
  await reply.getByRole("button", { name: "消息操作" }).click();
  await page.getByRole("menuitem", { name: "从此处创建分支" }).click();
  const branch = page.getByRole("dialog", { name: "创建会话分支" });
  assert.equal(await branch.locator("select").count(), 0);
  await branch.getByRole("combobox", { name: "分支历史起点" }).click();
  await page.getByRole("option").filter({ hasText: "完成所有原任务" }).click();
  await page.screenshot({ path: resolve(output, "nov20-branch-select.png") });
  await branch.getByRole("button", { name: "取消", exact: true }).click();
  checks.push("branch uses shared selector and supports choosing history");
  await page.evaluate(() => {
    const h = window.__qa.hub;
    const text =
      "[查看方案](report.md)\n\n" +
      "较长的交付说明。\n\n".repeat(70) +
      "[查看合并请求](https://example.com/merge_requests/42)";
    h.setState({
      page: "schedules",
      sessions: h.getState().sessions.map((s) => ({ ...s, status: "completed" })),
      schedules: [
        {
          id: "schedule-qa",
          name: "交付链接验收",
          agentId: "codex",
          profileId: "",
          workspaceId: "a",
          permissionMode: "auto",
          frequency: "daily",
          time: "09:00",
          intervalMinutes: 60,
          nextRun: Date.now() + 86400000,
          enabled: false,
          runs: [
            {
              id: "run-qa",
              sessionId: "qa",
              started: Date.now() - 60000,
              status: "completed",
              result: { text, finishedAt: Date.now(), files: [] },
            },
          ],
        },
      ],
    });
  });
  await page.getByRole("button", { name: /的执行详情/ }).click();
  const details = page.getByRole("dialog", { name: "交付链接验收 · 执行详情" });
  await details.getByRole("link", { name: "查看方案", exact: true }).click();
  const preview = details.getByRole("region", { name: "交付文件预览" });
  await preview.waitFor();
  assert(
    await preview.evaluate((el) => {
      const r = el.getBoundingClientRect(),
        body = el.closest(".modal-body").getBoundingClientRect();
      return r.top >= body.top - 2 && r.top < body.bottom;
    }),
    "local link must scroll its preview into view",
  );
  await details.getByRole("link", { name: "查看合并请求" }).click();
  await details.waitFor({ state: "hidden" });
  await page.waitForFunction(() => window.__qa.hub.getState().tool === "browser");
  await page.waitForFunction(() => {
    const dock = window.__qa.dock.getState();
    return (
      dock.tabs.find((tab) => tab.id === dock.activeId)?.url ===
      "https://example.com/merge_requests/42"
    );
  });
  checks.push(
    "scheduled local file links reveal and scroll preview; web links open built-in browser",
  );
  await writeFile(
    resolve(output, "nov20-fixes.json"),
    JSON.stringify({ passed: true, checks }, null, 2),
  );
  console.log("PASS NOV20", JSON.stringify(checks));
}
