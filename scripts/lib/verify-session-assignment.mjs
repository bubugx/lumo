import assert from "node:assert/strict";

export async function verifySessionAssignment(page) {
  const targets = {
    byMention: { id: "qa-assign-mention", name: "验收代码审查会话" },
    byDrag: { id: "qa-assign-drag", name: "验收设计评审会话" },
  };
  await page.evaluate((targets) => {
    const hub = window.__qa.hub.getState();
    const source = { ...hub.sessions[0], name: "验收派发来源会话" };
    hub.update({
      sidebarCollapsed: false,
      sessions: [source, ...Object.values(targets).map((target) => ({ ...source, ...target }))],
    });
  }, targets);

  const editor = page.getByRole("textbox", { name: "任务输入", exact: true });
  const editorTarget = (id) => editor.locator(`[data-id="session:${id}"]`);
  const chooseTarget = (target) =>
    page
      .getByRole("listbox", { name: "引用与命令建议" })
      .getByRole("option", { name: new RegExp(target.name) })
      .click();
  const waitForCalls = (count) =>
    page.waitForFunction(
      (count) =>
        window.__calls.filter(({ command }) => command === "session_assignment_send").length ===
        count,
      count,
    );
  const assignments = () =>
    page.evaluate(() =>
      window.__calls
        .filter(({ command }) => command === "session_assignment_send")
        .map(({ args }) => args),
    );
  const checkPayload = (payload, target, instruction) => {
    assert.equal(payload.sourceSessionId, "qa");
    assert.deepEqual(payload.sessionIds, [target.id]);
    assert.equal(payload.instruction, instruction);
    assert.ok(payload.commandId);
  };

  await editor.fill(`@${targets.byMention.name}`);
  await chooseTarget(targets.byMention);
  await editorTarget(targets.byMention.id).waitFor();
  const mentionInstruction = "请核对最近的代码改动并总结风险。";
  await editor.press("End");
  await page.keyboard.insertText(mentionInstruction);
  await editor.press("Enter");
  await waitForCalls(1);
  const mentioned = (await assignments())[0];
  checkPayload(mentioned, targets.byMention, mentionInstruction);
  await editorTarget(targets.byMention.id).waitFor({ state: "hidden" });
  assert.equal((await editor.innerText()).trim(), "");
  console.log("PASS @ session assignment sends the selected session ID and instruction");

  const originReceipt = page.locator(`[data-message-id="${mentioned.commandId}"]`);
  await originReceipt.getByText(mentionInstruction, { exact: true }).waitFor();
  await originReceipt.getByRole("button", { name: new RegExp(targets.byMention.name) }).click();
  await page.waitForFunction(
    (id) => window.__qa.hub.getState().activeSession === id,
    targets.byMention.id,
  );
  const incoming = page.locator(
    `[data-message-id="qa-assignment-message-${mentioned.commandId}-${targets.byMention.id}"]`,
  );
  await incoming.getByText(mentionInstruction, { exact: true }).waitFor();
  await incoming.getByRole("button", { name: /验收派发来源会话/ }).click();
  await page.waitForFunction(() => window.__qa.hub.getState().activeSession === "qa");
  await originReceipt.waitFor();
  console.log("PASS host replay displays the assignment and links source and target both ways");

  const dragInstruction = "请核对设计稿里的交互。";
  await editor.fill(dragInstruction);
  const row = page.locator(".chat-open").filter({ hasText: targets.byDrag.name });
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
  await editorTarget(targets.byDrag.id).waitFor();
  assert.match(await editor.innerText(), new RegExp(dragInstruction));
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), "qa");
  assert.equal((await assignments()).length, 1);

  const error = "验收用派发失败";
  await page.evaluate((error) => (window.__qaAssignmentError = error), error);
  await editor.press("Enter");
  await waitForCalls(2);
  await page.getByText(error, { exact: true }).waitFor();
  await editorTarget(targets.byDrag.id).waitFor();
  assert.match(await editor.innerText(), new RegExp(dragInstruction));
  checkPayload((await assignments())[1], targets.byDrag, dragInstruction);

  await page.evaluate(() => delete window.__qaAssignmentError);
  await editor.press("Enter");
  await waitForCalls(3);
  const [, failed, retry] = await assignments();
  checkPayload(retry, targets.byDrag, dragInstruction);
  assert.equal(retry.commandId, failed.commandId);
  await editorTarget(targets.byDrag.id).waitFor({ state: "hidden" });
  assert.equal((await editor.innerText()).trim(), "");
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), "qa");
  console.log("PASS dragged session preserves the draft and retries with the same command ID");

  await editor.fill(`@${targets.byMention.name}`);
  await chooseTarget(targets.byMention);
  await editor.press("End");
  await page.keyboard.insertText(`@${targets.byDrag.name}`);
  await chooseTarget(targets.byDrag);
  const sharedInstruction = "请分别整理与各自负责范围相关的结论。";
  await editor.press("End");
  await page.keyboard.insertText(sharedInstruction);
  await editor.press("Enter");
  await waitForCalls(4);
  const shared = (await assignments())[3];
  assert.equal(shared.sourceSessionId, "qa");
  assert.deepEqual(shared.sessionIds, [targets.byMention.id, targets.byDrag.id]);
  assert.equal(shared.instruction, sharedInstruction);
  assert.notEqual(shared.commandId, retry.commandId);
  console.log("PASS multiple session mentions use the same submission");
}
