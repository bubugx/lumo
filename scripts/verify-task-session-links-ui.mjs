import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";

// Production TaskInboxPage with the task-management fixture's transport.
// Native scheduler and conversation identity are checked by --session-links.
const output = resolve(
  process.env.LUMO_TASK_SESSION_LINKS_QA_OUTPUT || "work/qa/task-session-links",
);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 940 },
  recordVideo: { dir: output, size: { width: 1440, height: 940 } },
});
const page = await context.newPage(),
  checks = [],
  errors = [];
page.setDefaultTimeout(12000);
page.on("pageerror", (error) => errors.push(error.message));
const capture = async (name) => {
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.inbox-session-picker[data-state="open"]')].every(
      (node) => getComputedStyle(node).opacity === "1",
    ),
  );
  return page.screenshot({ path: join(output, `${name}.png`) });
};
const picker = page.getByRole("dialog", { name: "关联已有会话", exact: true });
let passed = false;
try {
  await page.goto(
    process.env.LUMO_TASK_SESSION_LINKS_QA_URL || "http://127.0.0.1:1504/?session-links=1",
  );
  await page.getByRole("button", { name: "查看任务：核对任务状态与操作", exact: true }).click();
  await page.getByRole("button", { name: "关联已有会话", exact: true }).click();
  await picker.waitFor();
  assert.equal(
    await picker.getByRole("button", { name: "选择会话：团队会话", exact: true }).count(),
    0,
  );
  assert.equal(
    await picker.getByRole("button", { name: "选择会话：旧归档会话", exact: true }).count(),
    0,
  );
  const search = picker.getByRole("searchbox", { name: "搜索可关联会话", exact: true });
  await search.fill("没有这个会话");
  await picker.getByText("没有匹配的会话", { exact: true }).waitFor();
  await search.fill("开发者工具");
  await picker
    .getByRole("button", { name: "选择会话：开发者工具 · 已有跟进会话", exact: true })
    .click();
  await capture("session-picker-light");
  await picker.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(
    (await page.evaluate(() => window.taskManagementQA.items())).find(
      (item) => item.id === "delete-task",
    ).sessionId,
    undefined,
  );
  checks.push(
    "Picker searches existing single conversations, hides team and archived sessions, supports empty results and cancellation without linking",
  );

  await page.getByRole("button", { name: "执行会话", exact: true }).click();
  await page.getByRole("button", { name: "关联已有会话", exact: true }).click();
  await picker.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "任务", exact: true }).click();
  await page
    .getByRole("textbox", { name: "任务名称", exact: true })
    .fill("开发者工具问题 · 保留任务修改");
  await page.getByRole("button", { name: "关联已有会话", exact: true }).click();
  await picker
    .getByRole("button", { name: "选择会话：开发者工具 · 已有跟进会话", exact: true })
    .click();
  await page.evaluate(() => {
    window.taskManagementQA.failNextLink = true;
  });
  await picker.getByRole("button", { name: "关联并跟进", exact: true }).click();
  await picker.getByRole("alert").filter({ hasText: "会话已更新" }).waitFor();
  await capture("session-link-retry");
  const saved = (await page.evaluate(() => window.taskManagementQA.items())).find(
    (item) => item.id === "delete-task",
  );
  assert.equal(saved.title, "核对任务状态与操作");
  assert.equal(saved.sessionId, undefined);
  assert.equal(
    await page.getByRole("textbox", { name: "任务名称", exact: true }).inputValue(),
    "开发者工具问题 · 保留任务修改",
  );
  await picker.getByRole("button", { name: "关联并跟进", exact: true }).focus();
  await page.keyboard.press("Enter");
  await picker.waitFor({ state: "hidden" });
  await page
    .locator(".inbox-task-conversation")
    .getByText("已有会话的检查与交付记录", { exact: true })
    .waitFor();
  const linked = (await page.evaluate(() => window.taskManagementQA.items())).find(
    (item) => item.id === "delete-task",
  );
  assert.equal(linked.sessionId, "existing-session");
  assert.equal(linked.stage, "review");
  assert.equal(linked.title, "开发者工具问题 · 保留任务修改");
  await capture("existing-conversation-followup");
  checks.push(
    "Both tabs expose linking; failed linking leaves persisted content untouched and preserves editor input for an atomic retry; Enter opens the original transcript",
  );

  await page.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  await page.getByRole("button", { name: "查看任务：补充发布渠道", exact: true }).click();
  for (const scenario of [
    { theme: "dark", width: 1440, height: 940, name: "session-picker-occupied-dark" },
    { theme: "light", width: 1050, height: 700, name: "session-picker-narrow" },
  ]) {
    await page.setViewportSize({ width: scenario.width, height: scenario.height });
    await page.evaluate(({ theme }) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle("dark", theme === "dark");
    }, scenario);
    await page.getByRole("button", { name: "关联已有会话", exact: true }).click();
    const occupied = picker.getByRole("button", {
      name: "选择会话：开发者工具 · 已有跟进会话",
      exact: true,
    });
    assert(await occupied.isDisabled());
    assert((await occupied.textContent()).includes("已关联任务"));
    await capture(scenario.name);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
  }
  checks.push(
    "Occupied conversations explain their task and cannot be selected; light, dark, narrow window and Escape dismissal work",
  );
  const writes = await page.evaluate(() => window.taskManagementQA.writes);
  assert.equal(writes.filter((write) => write.action === "link-session").length, 1);
  assert.deepEqual(errors, []);
  passed = true;
} catch (error) {
  await capture("session-links-failure");
  throw error;
} finally {
  await writeFile(
    join(output, "verification.json"),
    JSON.stringify({ passed, syntheticTransport: true, checks, errors }, null, 2),
  );
  await context.close();
  await page.video()?.saveAs(join(output, "session-link-ui.webm"));
  await page.video()?.delete();
  await browser.close();
  console.log(JSON.stringify({ passed, checks, errors }, null, 2));
}
