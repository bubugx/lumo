import assert from "node:assert/strict";
import { resolve } from "node:path";

export async function verifySessionAssignment(page, screenshots) {
  const source = { id: "qa", name: "任务详情修复" };
  const target = { id: "qa-assign-mention", name: "设计评审会话" };
  const prior = "任务详情的模型选择器和高级设置已经修复。";
  const excerpt = "验收时重点检查窄窗口下的控件对齐。";
  await page.evaluate(
    ({ source, target, prior, excerpt }) => {
      const hub = window.__qa.hub.getState();
      const base = hub.sessions[0];
      const message = (id, text) => ({
        id,
        role: "assistant",
        name: "Codex",
        time: Date.now(),
        blocks: [{ id, type: "text", text }],
      });
      hub.update({
        sidebarCollapsed: false,
        activityFloatEnabled: false,
        sessions: [
          { ...base, ...source, messages: [message("prior", prior)] },
          { ...base, ...target, messages: [message("excerpt", excerpt)] },
        ],
      });
      window.__autoComplete = true;
    },
    { source, target, prior, excerpt },
  );

  const editor = page.getByRole("textbox", { name: "任务输入", exact: true });
  const mention = editor.locator(`[data-id="session:${target.id}"]`);
  await editor.fill(`@${target.name}`);
  await page
    .getByRole("listbox", { name: "引用与命令建议" })
    .getByRole("option", { name: /设计评审会话/ })
    .click();
  await mention.waitFor();
  const input = "请把前面修复的窄窗口验收交给这个会话。";
  await editor.press("End");
  await page.keyboard.insertText(input);
  await editor.press("Enter");
  await page.waitForFunction(
    ({ input, source }) =>
      window.__request?.sessionId === source.id && window.__request.prompt.includes(input),
    { input, source },
  );
  const request = await page.evaluate(() => window.__request);
  assert.ok(request.prompt.includes(prior));
  assert.ok(request.prompt.includes(excerpt));
  assert.ok(request.prompt.includes("本会话的历史优先"));
  await page.locator(".text-reference-trigger").getByText(target.name, { exact: true }).waitFor();
  await page.getByText("执行完成", { exact: true }).waitFor();
  await mention.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), source.id);
  assert.equal(
    await page.evaluate(
      (id) => window.__qa.hub.getState().sessions.find((item) => item.id === id).messages.length,
      target.id,
    ),
    1,
  );
  console.log("PASS @ reference preserves the current run and carries named reference context");

  const handoff = "在 720px 窗口下检查模型选择器，交付一张布局截图并指出对齐问题。";
  await page.evaluate(
    async ({ source, target, handoff, runId }) => {
      const at = Date.now();
      const base = {
        time: at,
        blocks: [{ id: "handoff-text", type: "text", text: handoff }],
      };
      const incoming = {
        ...base,
        id: "qa-incoming",
        role: "user",
        name: source.name + " · Agent 派发",
        sessionAssignment: { sourceSessionId: source.id, sessionIds: [target.id] },
      };
      window.__recordAssignmentEvent(
        "qa-receipt",
        target.id,
        "queue.turn",
        {
          entry: {
            messageId: incoming.id,
            sessionId: target.id,
            revision: 1,
            ordinal: 1,
            status: "running",
            createdAt: at,
            updatedAt: at,
            message: incoming,
          },
        },
        at,
      );
      window.__recordAssignmentEvent(
        "qa-receipt",
        source.id,
        "session.assignment",
        {
          message: {
            ...base,
            id: "qa-receipt",
            role: "system",
            name: "已派发到会话",
            sessionAssignment: {
              sourceSessionId: source.id,
              sourceRunId: runId,
              sessionIds: [target.id],
              sessionNames: { [target.id]: target.name },
            },
          },
        },
        at,
      );
      await window.__qa.syncHostEvents();
    },
    { source, target, handoff, runId: request.runId },
  );
  const reply = page.locator("article.message.assistant").filter({ hasText: "执行完成" });
  const card = reply.getByRole("button", { name: /打开目标会话，设计评审会话/ });
  await card.waitFor();
  await card.getByText(handoff, { exact: true }).waitFor();
  assert.equal(await page.locator('[data-message-id="qa-receipt"]').count(), 0);
  await page.screenshot({ path: resolve(screenshots, "session-assignment-card.png") });
  await card.click();
  await page.waitForFunction((id) => window.__qa.hub.getState().activeSession === id, target.id);
  const incoming = page.locator('[data-message-id="qa-incoming"]');
  await incoming.getByText(handoff, { exact: true }).waitFor();
  await incoming.getByRole("button", { name: /返回来源会话，任务详情修复/ }).click();
  await card.waitFor();
  console.log(
    "PASS persisted assignment event attaches a card to the Agent reply and links both sessions",
  );

  await editor.fill("请参考该会话的验收要求。");
  const row = page
    .getByRole("region", { name: "项目 A 的会话", exact: true })
    .locator(".chat-open")
    .filter({ hasText: target.name });
  await row.scrollIntoViewIfNeeded();
  const rowBox = await row.boundingBox();
  const editorBox = await editor.boundingBox();
  assert.ok(rowBox && editorBox);
  await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rowBox.x + rowBox.width / 2 + 8, rowBox.y + rowBox.height / 2);
  await page.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height / 2, {
    steps: 12,
  });
  await page.mouse.up();
  await mention.waitFor();
  assert.match(await editor.innerText(), /请参考该会话的验收要求/);
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), source.id);
  console.log("PASS dragging a session inserts a reference into the current draft");
}
