/* eslint-disable no-restricted-syntax -- This file drives the bundled plugin in a browser. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { chromium } from "playwright";

const root = new URL("../", import.meta.url);
const output = resolve(
  process.env.LUMO_REQUIREMENTS_LANGUAGE_QA || "work/requirements-language-qa",
);
const [panel, bundle] = await Promise.all([
  readFile(new URL("panel.html", root), "utf8"),
  readFile(new URL("index.js", root), "utf8"),
]);
await mkdir(output, { recursive: true });
const now = Date.now();
const doc = {
  id: "language-qa",
  number: "REQ-0001",
  title: "修改发布流程",
  status: "ready",
  priority: "normal",
  revision: 1,
  documentRevision: 1,
  createdAt: now - 3_600_000,
  updatedAt: now,
  plannedStart: now - 1_800_000,
  plannedEnd: now + 1_800_000,
  tags: [],
  assigneeIds: [],
  associations: { sessionIds: ["qa"], projectIds: [] },
  workflow: {
    states: [
      { id: "ready", label: "待开发" },
      { id: "team-review", label: "团队自定审核" },
    ],
    transitions: [{ from: "ready", to: "team-review" }],
  },
  plainText: "服务端提供的需求内容",
  document: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "服务端提供的需求内容" }] }],
  },
  activity: [],
  comments: [],
};
const server = createServer((request, response) => {
  if (request.url === "/plugin.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(bundle);
    return;
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(
    `<html lang="zh-CN" data-lumo-plugin><head><meta charset="utf-8"></head><body>${panel}<script src="/plugin.js"></script></body></html>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1120, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((doc) => {
    const responses = {
      "context.read": { sessionId: "qa", surface: "tool", roles: [] },
      "requirements.bound": { requirement: doc, requirements: [doc] },
      "requirements.get": doc,
      "requirements.list": { items: [doc], total: 1, states: doc.workflow.states },
      "requirements.targets": { sessions: [], projects: [] },
      "requirements.groups": { groups: [] },
      "editor.context": { roles: [], profiles: [] },
    };
    window.lumo = { on: () => () => {}, invoke: async (method) => responses[method] ?? null };
  }, doc);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const editor = page.locator(".requirement-prose[contenteditable=true]");
  await editor.fill("尚未保存的输入");
  const switchLanguage = (language) =>
    page.evaluate((language) => {
      document.documentElement.lang = language;
      window.dispatchEvent(new Event("lumo:language-change"));
    }, language);
  await switchLanguage("en");
  await page.getByRole("button", { name: "Save", exact: true }).waitFor();
  await page.getByText("Ready for development", { exact: true }).first().waitFor();
  await page.getByText("团队自定审核", { exact: true }).first().waitFor();
  assert.equal(await editor.innerText(), "尚未保存的输入");
  assert.equal(await editor.getAttribute("aria-label"), "Requirement content");
  for (const width of [420, 800, 1120]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.screenshot({ path: resolve(output, `en-requirement-${width}.png`) });
  }
  await page.getByRole("tab", { name: "Gantt chart", exact: true }).click();
  await page.getByRole("button", { name: "Expand Gantt chart", exact: true }).click();
  const gantt = page.getByRole("dialog", { name: "Requirement execution chart", exact: true });
  await gantt.getByText("Scheduled dates", { exact: true }).waitFor();
  for (const width of [420, 1120]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    const ticks = await gantt.locator(".gantt-axis time:visible").evaluateAll((labels) =>
      labels.map((label) => {
        const { left, right } = label.getBoundingClientRect();
        return { left, right };
      }),
    );
    assert(
      ticks.every((tick, index) => index === 0 || tick.left >= ticks[index - 1].right - 1),
      `Gantt axis labels should fit at ${width} px`,
    );
    const clipped = await gantt
      .locator(".gantt-bar span")
      .evaluateAll((labels) =>
        labels
          .filter((label) => label.scrollWidth > label.clientWidth + 1)
          .map((label) => label.textContent),
      );
    assert.deepEqual(clipped, [], `Gantt bar labels should fit at ${width} px`);
    await page.screenshot({ path: resolve(output, `en-gantt-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await switchLanguage("zh-CN");
  await page.getByRole("button", { name: "保存", exact: true }).waitFor();
  assert.equal(await editor.innerText(), "尚未保存的输入");
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify({ passed: true, widths: [420, 800, 1120] }, null, 2) + "\n",
  );
  console.log(`Requirements language UI verified: ${output}`);
} finally {
  await browser?.close();
  server.close();
}
