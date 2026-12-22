import assert from "node:assert/strict";
import { join } from "node:path";

function contrast(first, second) {
  const luminance = (color) =>
    color
      .match(/\d+/g)
      .slice(0, 3)
      .map((value) => Number(value) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

export async function verifyMessageContextMenu(page, output) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => {
    const state = window.__qa.hub.getState();
    state.update({
      sessions: state.sessions.map((session) => ({
        ...session,
        messages: [
          {
            id: "menu-user",
            role: "user",
            name: "你",
            time: 1,
            blocks: [{ id: "menu-prompt", type: "text", text: "请核对交付结果。" }],
            attachments: [
              { id: "menu-attachment", name: "验收材料.md", mime: "text/markdown", size: 32 },
              { id: "menu-image", name: "验收截图.png", mime: "image/png", size: 32 },
            ],
          },
          {
            id: "menu-reply",
            role: "assistant",
            name: "Codex",
            time: 2,
            status: "completed",
            blocks: [
              {
                id: "menu-text",
                type: "text",
                text: "可以选中这段文字并添加到聊天。\n\n[验收网页](https://example.com/guide) · [项目文档](src/guide.md)\n\n```text\n独立代码片段\n```",
              },
            ],
          },
        ],
      })),
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => (window.__menuClipboard = text) },
    });
  });
  const menu = page.getByRole("menu", { name: "消息右键菜单" });
  const item = (name) => menu.getByRole("menuitem", { name, exact: true });
  const web = page.getByRole("link", { name: "验收网页" });
  const file = page.getByRole("link", { name: "项目文档" });
  const reply = page.locator("#message-menu-reply");
  const excerpt = reply.getByText("可以选中这段文字并添加到聊天。");
  const selectionText = "可以选中这段文字并添加到聊天。";
  const highlight = () =>
    page.evaluate(() =>
      [...(CSS.highlights?.get("lumo-message-selection") ?? [])]
        .map((range) => range.toString())
        .join(""),
    );
  const verifyColors = async () => {
    const colors = await excerpt.evaluate((element) => {
      const selection = getComputedStyle(element, "::selection");
      const surface = getComputedStyle(document.documentElement).backgroundColor;
      return { selection: selection.backgroundColor, text: selection.color, surface };
    });
    assert(contrast(colors.text, colors.selection) >= 4.5);
    assert(contrast(colors.selection, colors.surface) >= 1.5);
    for (const link of [web, file]) {
      const { color, textDecorationLine } = await link.evaluate((element) => {
        const styles = getComputedStyle(element);
        return { color: styles.color, textDecorationLine: styles.textDecorationLine };
      });
      assert(contrast(color, colors.surface) >= 4.5);
      assert(textDecorationLine.includes("underline"));
    }
  };
  const selectExcerpt = () =>
    excerpt.evaluate((element) => {
      document.activeElement?.blur();
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const rect = range.getClientRects()[0];
      return { x: rect.right - 8, y: rect.top + rect.height / 2 };
    });
  const openSelection = async () => {
    await excerpt.scrollIntoViewIfNeeded();
    const point = await selectExcerpt();
    await page.mouse.click(point.x, point.y, { button: "right" });
    await item("复制所选文字").waitFor();
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
  };
  const openAt = async (target) => {
    await target.scrollIntoViewIfNeeded();
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await target.click({ button: "right" });
  };
  const expectCopied = (text) =>
    page.waitForFunction((expected) => window.__menuClipboard === expected, text);
  await verifyColors();
  await openSelection();
  assert.equal(await menu.getByRole("menuitem").count(), 3);
  await page.evaluate(() => getSelection().removeAllRanges());
  assert.equal(await highlight(), selectionText);
  await page.screenshot({ path: join(output, "message-menu-text-light.png") });
  await item("复制所选文字").click();
  await expectCopied(selectionText);
  assert.equal(await highlight(), "");
  await openSelection();
  await item("添加到对话").click();
  await page
    .locator(".composer .text-reference-chip")
    .getByText("可以选中这段文字并添加到聊天。")
    .waitFor();
  await openSelection();
  await item("在侧边聊天中提问").click();
  await page.waitForFunction(() =>
    window.__qa.dock
      .getState()
      .tabs.some(
        (tab) => tab.kind === "side-chat" && tab.textReferences?.[0]?.messageId === "menu-reply",
      ),
  );
  await page.evaluate(() => {
    const dock = window.__qa.dock.getState();
    for (const tab of dock.tabs) if (tab.kind === "side-chat") dock.close(tab.id);
    window.__qa.hub.getState().update({ tool: null });
  });
  await web.focus();
  await page.keyboard.press("Shift+F10");
  await item("在浏览器中预览").waitFor();
  assert.equal(await menu.getByRole("menuitem").count(), 2);
  await item("复制链接").focus();
  await page.keyboard.press("Enter");
  await expectCopied("https://example.com/guide");
  await web.click({ button: "right" });
  await item("在浏览器中预览").click();
  await page.waitForFunction(() =>
    window.__qa.dock
      .getState()
      .tabs.some(
        (tab) =>
          tab.kind === "browser" &&
          tab.url === "https://example.com/guide" &&
          tab.sessionId === "qa",
      ),
  );
  await page.evaluate(() => {
    const dock = window.__qa.dock.getState();
    for (const tab of dock.tabs) if (tab.kind === "browser") dock.close(tab.id);
    window.__qa.hub.getState().update({ tool: null });
    window.__qa.theme.getState().set({ mode: "dark" });
  });
  await verifyColors();
  await openSelection();
  await page.evaluate(() => getSelection().removeAllRanges());
  assert.equal(await highlight(), selectionText);
  await page.screenshot({ path: join(output, "message-menu-text-dark.png") });
  await close();
  assert.equal(await highlight(), "");
  await file.click({ button: "right" });
  await item("在文件查看器中预览").waitFor();
  const dark = await menu.evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.screenshot({ path: join(output, "message-menu-file-dark.png") });
  await item("在文件夹中显示").click();
  await page.waitForFunction(() =>
    window.__calls.some(
      ({ command, args }) =>
        command === "reveal_workspace_file" && args.cwd === "/qa/a" && args.path === "src/guide.md",
    ),
  );
  await page.getByRole("button", { name: /guide\.md/ }).click({ button: "right" });
  await item("在文件查看器中预览").click();
  await page.waitForFunction(() =>
    window.__qa.dock
      .getState()
      .tabs.some(
        (tab) => tab.kind === "files" && tab.files?.some((entry) => entry.path === "src/guide.md"),
      ),
  );
  await file.click({ button: "right" });
  await item("在终端中打开").click();
  await page.waitForFunction(() =>
    window.__calls.some(
      ({ command, args }) =>
        command === "terminal_open" && args.cwd === "/qa/a/src" && args.sessionId === "qa",
    ),
  );
  await page.evaluate(() => {
    const dock = window.__qa.dock.getState();
    for (const tab of dock.tabs) dock.close(tab.id);
    window.__qa.hub.getState().update({ tool: null });
    window.__qa.theme.getState().set({ mode: "light" });
  });
  await page.setViewportSize({ width: 900, height: 600 });
  const attachment = page.getByRole("button", { name: "预览附件 验收材料.md" });
  await openAt(attachment);
  await item("复制文件名").waitFor();
  const light = await menu.evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.notEqual(dark, light);
  const bounds = await menu.boundingBox();
  assert(
    bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.x + bounds.width <= 900 &&
      bounds.y + bounds.height <= 600,
  );
  await page.screenshot({ path: join(output, "message-menu-attachment-narrow.png") });
  await item("复制文件").click();
  await page.waitForFunction(() =>
    window.__calls.some(
      ({ command, args }) =>
        command === "copy_chat_attachment_to_clipboard" && args.attachmentId === "menu-attachment",
    ),
  );
  await page.getByRole("button", { name: "预览附件 验收截图.png" }).click({ button: "right" });
  await page
    .getByRole("menu", { name: "图片右键菜单" })
    .getByRole("menuitem", { name: "预览图片" })
    .click();
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await openAt(reply.locator("pre"));
  await item("复制代码").click();
  await expectCopied("独立代码片段");
  await web.focus();
  await page.keyboard.press("Shift+F10");
  await menu.waitFor();
  await close();
  await page.waitForFunction(
    (element) => document.activeElement === element,
    await web.elementHandle(),
  );
  console.log("PASS message context menu selection, keyboard, file tools, themes and viewport");
}
