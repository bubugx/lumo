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
            fileChanges: [
              { path: "src/main.ts", status: "M", additions: 7, deletions: 1 },
              { path: "src/removed.ts", status: "D", additions: 0, deletions: 4 },
            ],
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
  const addToConversation = item("将文件添加到会话");
  const web = page.getByRole("link", { name: "验收网页" });
  const file = page.getByRole("link", { name: "项目文档" });
  const reply = page.locator("#message-menu-reply");
  const draft = page.locator('.conversation[data-session-id="qa"] .composer');
  const artifact = reply
    .getByRole("region", { name: "交付产物" })
    .getByRole("button", { name: /guide\.md/ });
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
    await page.mouse.move(0, 0);
    await page.keyboard.press("Tab");
    for (const link of [web, file]) {
      await link.evaluate((element) => element.blur());
      const color = await link.evaluate((element) => getComputedStyle(element).color);
      assert(contrast(color, colors.surface) >= 4.5);
      await link.focus();
      const focused = await link.evaluate((element) => {
        const styles = getComputedStyle(element);
        return { color: styles.color, outlineWidth: parseFloat(styles.outlineWidth) };
      });
      assert.notEqual(focused.color, color);
      assert(contrast(focused.color, colors.surface) >= 4.5);
      assert(focused.outlineWidth >= 2);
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
  await artifact.waitFor();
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
        (tab) =>
          tab.kind === "side-chat" &&
          tab.sideSessionId &&
          tab.textReferences?.[0]?.messageId === "menu-reply",
      ),
  );
  await page.evaluate(() => {
    const dock = window.__qa.dock.getState();
    const side = dock.tabs.find((tab) => tab.id === dock.activeId).sideSessionId;
    const hub = window.__qa.hub.getState();
    hub.update({
      sessions: hub.sessions.map((session) =>
        session.id === side
          ? {
              ...session,
              messages: [
                {
                  id: "menu-side-reply",
                  role: "assistant",
                  name: "Codex",
                  time: 3,
                  status: "completed",
                  blocks: [],
                  fileChanges: [{ path: "src/side.ts", status: "M" }],
                },
              ],
            }
          : session,
      ),
    });
  });
  const sideChat = page.getByRole("region", { name: "侧边聊天" });
  await openAt(sideChat.getByRole("button", { name: "src/side.ts", exact: true }));
  await addToConversation.click();
  await sideChat
    .locator(".composer .text-reference-chip")
    .getByText("side.ts", { exact: true })
    .waitFor();
  assert.equal(await draft.getByText("side.ts", { exact: true }).count(), 0);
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
  await draft.locator('[contenteditable="true"]').fill("继续核对这几个文件");
  await openAt(artifact);
  await addToConversation.click();
  await draft.locator(".text-reference-chip").getByText("guide.md", { exact: true }).waitFor();
  const changes = reply.getByRole("region", { name: "本次文件变更" });
  await openAt(changes.getByRole("button", { name: /src\/main\.ts/ }));
  await addToConversation.click();
  await draft.locator(".text-reference-chip").getByText("main.ts", { exact: true }).waitFor();
  await page.waitForFunction(() =>
    ["src/guide.md", "src/main.ts"].every((path) =>
      window.__calls.some(
        ({ command, args }) =>
          command === "import_attachment" &&
          args.sessionId === "qa" &&
          atob(args.data) === `File content: ${path}`,
      ),
    ),
  );
  await openAt(changes.getByRole("button", { name: /src\/removed\.ts/ }));
  assert.equal(await addToConversation.getAttribute("aria-disabled"), "true");
  await close();
  assert.equal(await draft.locator('[contenteditable="true"]').innerText(), "继续核对这几个文件");
  assert.equal(
    await page.evaluate(() => window.__calls.some(({ command }) => command === "run_agent")),
    false,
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
  await openAt(attachment);
  await addToConversation.click();
  await draft.locator(".text-reference-chip").getByText("验收材料.md", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() =>
      window.__calls.some(
        ({ command, args }) =>
          command === "read_chat_attachment" &&
          args.sessionId === "qa" &&
          args.attachmentId === "menu-attachment",
      ),
    ),
    true,
  );
  for (const name of ["guide.md", "main.ts", "验收材料.md"])
    await draft.getByRole("button", { name: `移除引用 ${name}`, exact: true }).click();
  await draft.locator('[contenteditable="true"]').fill("");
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
  await web.scrollIntoViewIfNeeded();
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
