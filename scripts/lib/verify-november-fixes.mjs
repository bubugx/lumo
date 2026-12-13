import assert from "node:assert/strict";
import { resolve } from "node:path";
export async function verifyNovemberFixes(page, output) {
  await page.evaluate(() => {
    const hub = window.__qa.hub,
      base = hub.getState().sessions[0];
    hub.getState().update({
      tool: null,
      activeSession: base.id,
      sessions: [
        {
          ...base,
          status: "idle",
          messages: Array.from({ length: 100 }, (_, i) => ({
            id: "nov-" + i,
            role: i % 2 ? "assistant" : "user",
            name: i % 2 ? "Codex" : "你",
            agentId: "codex",
            time: Date.now() + i,
            status: "completed",
            blocks: [
              {
                id: "nov-text-" + i,
                type: "text",
                text: `历史 ${i}\n\n` + "正常显示的历史内容。".repeat(50),
              },
            ],
          })),
        },
      ],
    });
  });
  const scroll = page.locator(".conversation-scroll");
  await page.locator("#message-nov-99").waitFor();
  assert.equal(await page.getByText(/查看更早的消息/).count(), 0);
  for (let i = 0; i < 16; i++) {
    if (await page.locator("#message-nov-0").count()) break;
    await scroll.evaluate((e) => (e.scrollTop = 0));
    await page.waitForTimeout(150);
  }
  await page.locator("#message-nov-0").waitFor();
  const message = page.locator("#message-nov-0");
  await message.getByRole("button", { name: "编辑", exact: true }).click();
  const inlineEditor = message.getByRole("textbox", { name: "编辑消息内容" });
  await inlineEditor.click();
  await inlineEditor.press("ControlOrMeta+a");
  await page.keyboard.insertText("在原位置编辑的消息");
  await page.waitForFunction(
    () =>
      document.querySelector(".message-inline-editor [role=textbox]")?.textContent ===
      "在原位置编辑的消息",
  );
  assert.equal(
    (await page.getByRole("textbox", { name: "任务输入", exact: true }).innerText()).trim(),
    "",
  );
  const editorWidth = await message
    .locator(".message-inline-editor")
    .evaluate((e) => e.getBoundingClientRect().width);
  const messageWidth = await message.evaluate((e) => e.getBoundingClientRect().width);
  assert(editorWidth >= messageWidth - 2, `editor width ${editorWidth} vs message ${messageWidth}`);
  assert.equal(await message.locator(".rich-editor .tiptap").count(), 1);
  assert.equal(await message.locator(".send-button").count(), 1);
  assert.equal(await message.locator(".user-message-actions .message-more-actions").count(), 1);
  await page.screenshot({ path: resolve(output, "november-inline-edit.png") });
  await message.getByRole("button", { name: "取消", exact: true }).click();
  await page.locator("#message-nov-3").getByRole("button", { name: "消息操作" }).click();
  await page.getByRole("menuitem", { name: "从此处创建分支" }).click();
  await page.getByRole("combobox", { name: "分支历史起点" }).click();
  await page.getByRole("option").filter({ hasText: "历史 2" }).first().click();
  await page.getByRole("button", { name: "创建分支", exact: true }).click();
  await page.waitForFunction(() => window.__qa.hub.getState().sessions[0].messages.length === 2);
  const fork = await page.evaluate(() => window.__qa.hub.getState().sessions[0]);
  assert(fork.messages[0].blocks[0].text.startsWith("历史 2"));
  assert(fork.messages[1].blocks[0].text.startsWith("历史 3"));
  const first = page.locator(".message").first();
  await first.getByRole("button", { name: "消息操作" }).click();
  await page.getByRole("menuitem", { name: "移除这条消息" }).click();
  await page.getByRole("button", { name: "移除消息", exact: true }).click();
  await page.waitForFunction(() => window.__qa.hub.getState().sessions[0].messages.length === 1);
  const box = await page.locator(".conversation").boundingBox();
  await page.evaluate(
    ({ x, y }) =>
      window.__qaNativeDrop({
        payload: {
          type: "drop",
          position: {
            x: x * (/Mac/i.test(navigator.platform) ? 1 : devicePixelRatio),
            y: y * (/Mac/i.test(navigator.platform) ? 1 : devicePixelRatio),
          },
          paths: ["/fixture/导入资料.txt"],
        },
      }),
    { x: box.x + 30, y: box.y + 30 },
  );
  await page.locator(".composer-attachments").getByTitle("导入资料.txt", { exact: true }).waitFor();
  await page.evaluate(
    ({ x, y }) =>
      window.__qaNativeDrop({
        payload: {
          type: "drop",
          position: {
            x: x * (/Mac/i.test(navigator.platform) ? 1 : devicePixelRatio),
            y: y * (/Mac/i.test(navigator.platform) ? 1 : devicePixelRatio),
          },
          paths: ["/fixture/folder"],
        },
      }),
    { x: box.x + 30, y: box.y + 30 },
  );
  await page
    .getByRole("textbox", { name: "任务输入", exact: true })
    .locator('[data-type="mention"][data-id="directory:/fixture/folder"]')
    .waitFor();
  const importsBefore = await page.evaluate(
    () => window.__calls.filter((c) => c.command === "import_attachment_path").length,
  );
  await page.evaluate(
    ({ x, y }) => {
      const payload = {
        type: "drop",
        position: {
          x: x * (/Mac/i.test(navigator.platform) ? 1 : devicePixelRatio),
          y: y * (/Mac/i.test(navigator.platform) ? 1 : devicePixelRatio),
        },
        paths: ["/fixture/去重.txt"],
      };
      window.__qaNativeDrop({ payload });
      window.__qaNativeDrop({ payload });
    },
    { x: box.x + 30, y: box.y + 30 },
  );
  await page.locator(".composer-attachments").getByTitle("去重.txt", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(
      () => window.__calls.filter((c) => c.command === "import_attachment_path").length,
    ),
    importsBefore + 1,
  );
  await page.locator(".conversation-scroll").dispatchEvent("drop", {
    dataTransfer: await page.evaluateHandle(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["会话区 DOM 拖放"], "DOM拖入.txt", { type: "text/plain" }));
      return dt;
    }),
  });
  await page.locator(".composer-attachments").getByTitle("DOM拖入.txt", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(output, "november-branch-drop.png") });
  await page.evaluate(() => {
    const h = window.__qa.hub,
      s = h.getState().sessions[0];
    h.getState().update({
      sessions: [
        {
          ...s,
          messages: [
            {
              id: "artifacts-qa",
              role: "assistant",
              name: "Codex",
              time: Date.now(),
              status: "completed",
              blocks: [{ id: "delivery-text", type: "text", text: "交付完成" }],
              fileChanges: Array.from({ length: 9 }, (_, i) => ({
                path: `artifacts/report-${i}.html`,
                status: "A",
              })),
            },
          ],
        },
      ],
    });
  });
  await page.locator(".message-artifact-card").nth(4).waitFor();
  assert.equal(await page.locator(".message-artifact-card").count(), 5);
  await page.getByRole("button", { name: "展开其余 4 个产物" }).click();
  assert.equal(await page.locator(".message-artifact-card").count(), 9);
  await page.getByRole("button", { name: "收起产物" }).click();
  await page.evaluate(() =>
    window.__qa.hub.getState().update({ tool: "files", toolWidth: 9999, sidebarCollapsed: false }),
  );
  await page.getByPlaceholder("筛选文件…").waitFor();
  await page.getByPlaceholder("筛选文件…").fill("方案.html");
  await page
    .locator(".workspace-file-tree")
    .getByRole("button", { name: ".lumo/sessions/test/artifacts/方案.html", exact: true })
    .waitFor();
  const gutter = await page.evaluate(
    () =>
      document.querySelector(".app-tools").getBoundingClientRect().left -
      document.querySelector(".sidebar").getBoundingClientRect().right,
  );
  assert(gutter <= 2, `unexpected gutter ${gutter}`);
  await page.screenshot({ path: resolve(output, "november-file-search-dock.png") });
  console.log(
    "PASS 自动向上加载全部历史、原位编辑、任意历史范围分支、移除消息、WebView 文件拖入附件、产物默认5个、子目录搜索、工具面板接合间距",
  );
}
