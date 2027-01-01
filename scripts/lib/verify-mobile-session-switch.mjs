import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { artifactTouch, waitForArtifactPreview } from "./artifact-touch.mjs";

export function createMobileSessionSwitchFixture(useHub) {
  const longText = "缓存长正文，用于验证切换时无需重新下载。".repeat(2000) + "\n\n长正文完整结尾";
  const message = (id, text, role = "assistant") => ({
    id,
    role,
    name: role === "user" ? "你" : "Agent",
    time: Date.now(),
    status: "completed",
    blocks: [{ id: `${id}-text`, type: "text", text }],
  });
  const history = Array.from({ length: 32 }, (_, i) =>
    message(`a-history-${i}`, `历史阅读位置 ${i}`, i % 2 ? "assistant" : "user"),
  );
  const reply = message("a-reply", "会话 A 的结构化答复");
  reply.blocks = [
    { id: "a-intro", type: "text", text: "## 会话 A 的结构化答复\n\n完整结构应在切换后立即显示。" },
    {
      id: "a-tool",
      type: "tool",
      text: '{"command":"verify","output":"执行详情已经缓存"}',
      status: "completed",
    },
    { id: "a-long", type: "text", text: longText },
    { id: "a-finish", type: "text", text: "会话 A 已完整显示" },
  ];
  const base = (id, name, messages) => ({
    id,
    name,
    renamed: true,
    agentId: "codex",
    workspaceId: "",
    profileId: "",
    mode: "single",
    permissionMode: "ask",
    status: "completed",
    nativeIds: {},
    roleIds: [],
    created: Date.now(),
    messages,
  });
  useHub.setState({
    sessions: [
      base("switch-a", "会话 A 结构缓存", [
        ...history,
        message("a-question", "检查会话 A 的缓存", "user"),
        reply,
      ]),
      base("switch-b", "会话 B 独立内容", [
        message("b-question", "切换到会话 B", "user"),
        message("b-reply", "会话 B 的独立答复"),
      ]),
      {
        ...base("switch-c", "会话 C 执行中", [
          message("c-question", "继续执行", "user"),
          message("c-reply", "会话 C 初始进展"),
        ]),
        status: "thinking",
      },
    ],
  });
  return { delay: 1000, requests: [], responses: [], failSession: "" };
}

export async function verifyMobileSessionSwitch({
  page,
  fixture,
  useHub,
  dispatch,
  send,
  output,
  artifactsOnly = false,
}) {
  const evidence = { passed: false, checks: [], screenshots: [], fixtureOnly: true };
  const pass = (name, details = {}) => {
    evidence.checks.push({ name, ...details });
    console.log("PASS", name, JSON.stringify(details));
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const history = page.getByTestId("conversation-message-history");
  const latest = button("回到最新消息");
  const bottomGap = () =>
    history.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
  const open = async (name) => {
    await button("切换会话").click();
    await button(`打开会话：${name}`).click();
    await page.getByRole("dialog", { name: "会话列表", exact: true }).waitFor({ state: "hidden" });
  };
  const until = async (check) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (check()) return;
      await page.waitForTimeout(25);
    }
    throw Error("session switch fixture assertion timed out");
  };
  const capture = async (name) => {
    await page.screenshot({ path: join(output, `${name}.png`) });
    evidence.screenshots.push(`${name}.png`);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  const source = (id) => useHub.getState().sessions.find((session) => session.id === id);
  const update = (id, change) =>
    useHub.setState({
      sessions: useHub
        .getState()
        .sessions.map((session) => (session.id === id ? change(session) : session)),
    });
  const push = async () =>
    send({ type: "snapshot", result: await dispatch({ type: "request", method: "snapshot" }) });
  const views = (id) =>
    fixture.responses.filter(
      (response) => response.method === "view_session" && response.args.sessionId === id,
    );
  try {
    if (!artifactsOnly) {
      await open("会话 A 结构缓存");
      await page.getByText("正在同步会话…", { exact: true }).waitFor();
      assert.equal(await page.getByText("会话 A 已完整显示", { exact: true }).count(), 0);
      await page.getByText("会话 A 已完整显示", { exact: true }).waitFor();
      await page.getByText("长正文完整结尾", { exact: true }).waitFor();
      assert(Math.abs(await bottomGap()) < 3, "newly loaded history must start at the bottom");
      const group = button("执行过程，共 1 项");
      assert.equal(await group.count(), 1);
      await history.dispatchEvent("wheel", { deltaY: -1 });
      await group.click();
      const tool = page.getByRole("button", { name: /运行工具|执行命令|工具调用|verify/ }).first();
      const fullReads = fixture.requests.filter(
        (request) => request.method === "get_message",
      ).length;
      assert(fullReads >= 2, "long text must actually cross encrypted chunks before it is cached");
      await capture("session-a-complete");
      pass("首次打开只展示同步状态，完整消息到达后显示执行分组和完整长正文", {
        fullTextReads: fullReads,
      });

      // Read near the start of the loaded page, then return to the same position.
      await history.evaluate((node) => {
        node.scrollTop = 500;
      });
      await page.waitForTimeout(180);
      const readingY = await history.evaluate((node) => node.scrollTop);
      await open("会话 B 独立内容");
      await page.getByText("会话 B 的独立答复", { exact: true }).waitFor();
      await push(); // The production preview of A must not erase cached tool blocks.
      const beforeResponses = views("switch-a").length;
      const start = Date.now();
      await open("会话 A 结构缓存");
      await page.getByText("会话 A 已完整显示", { exact: true }).waitFor();
      assert(
        Date.now() - start < fixture.delay,
        "cached UI must arrive before the delayed source response",
      );
      assert.equal(await group.getAttribute("aria-expanded"), "true");
      assert.equal(await page.getByText("长正文完整结尾", { exact: true }).count(), 1);
      const restoredY = await history.evaluate((node) => node.scrollTop);
      assert(Math.abs(restoredY - readingY) < 12, JSON.stringify({ readingY, restoredY }));
      assert.equal(await page.getByText("正在同步会话…", { exact: true }).count(), 0);
      assert.equal(
        fixture.requests.filter((request) => request.method === "get_message").length,
        fullReads,
      );
      await capture("session-a-cached-before-response");
      await until(() => views("switch-a").length > beforeResponses);
      await page.waitForTimeout(fixture.delay + 100);
      const warm = views("switch-a").at(-1),
        cold = views("switch-a")[0];
      assert.equal(warm.unchanged, true);
      assert(warm.bytes < 200);
      pass("切回时立即恢复完整结构、长正文、展开状态和阅读位置，不重复读取正文", {
        readingY,
        restoredY,
        coldBytes: cold.bytes,
        warmBytes: warm.bytes,
      });

      await page.getByRole("tab", { name: /^Lumo 管家/ }).click();
      await page.getByRole("tab", { name: "设备", exact: true }).click();
      await page.getByRole("tab", { name: "会话", exact: true }).click();
      assert.match(page.url(), /#\/chat\/switch-a$/);
      assert(await page.getByText("会话 A 已完整显示", { exact: true }).isVisible());
      assert.equal(await group.getAttribute("aria-expanded"), "true");
      pass("从管家经设备切回会话标签，恢复上次打开的会话和缓存内容");

      await open("会话 C 执行中");
      await page.getByText("会话 C 初始进展", { exact: true }).waitFor();
      await open("会话 B 独立内容");
      update("switch-c", (session) => ({
        ...session,
        messages: session.messages.map((message) =>
          message.id === "c-reply"
            ? { ...message, blocks: [{ ...message.blocks[0], text: "会话 C 最新进展" }] }
            : message,
        ),
      }));
      await push();
      await open("会话 C 执行中");
      assert.equal(await page.getByText("会话 B 的独立答复", { exact: true }).count(), 0);
      await page.getByText("会话 C 最新进展", { exact: true }).waitFor();
      assert.equal(views("switch-c").at(-1).unchanged, false);
      await capture("session-c-live-update");
      pass("后台运行的会话发生变化后自动获取新版本，其他会话内容不串入");

      const inlineBlock = "c-inline-truncation";
      const lastPreviewLine = "\n\n1. 截取前的最后一项";
      const preview =
        "长正文".repeat(6000).slice(0, 16000 - lastPreviewLine.length) + lastPreviewLine;
      update("switch-c", (session) => ({
        ...session,
        messages: session.messages.map((message) =>
          message.id === "c-reply"
            ? {
                ...message,
                status: "thinking",
                blocks: [
                  ...message.blocks,
                  {
                    id: inlineBlock,
                    type: "text",
                    text: preview + "，展开后仍在同一项。\n\n展开后的完整正文结尾",
                  },
                ],
              }
            : message,
        ),
      }));
      const inlineRead = button("加载完整消息");
      const inlineRequests = () =>
        fixture.requests.filter(
          (request) => request.method === "get_message" && request.args.blockId === inlineBlock,
        );
      fixture.failMessageBlock = inlineBlock;
      await push();
      await inlineRead.waitFor();
      assert(
        await inlineRead.evaluate((node) =>
          node.previousSibling.textContent.endsWith("截取前的最后一项"),
        ),
      );
      assert.equal(await page.getByText("查看完整内容", { exact: true }).count(), 0);
      assert.equal(inlineRequests().length, 0);
      await inlineRead.tap();
      const inlineRetry = button("…加载失败，重试");
      await inlineRetry.waitFor();
      assert(
        await inlineRetry.evaluate((node) =>
          node.previousSibling.textContent.endsWith("截取前的最后一项"),
        ),
      );
      await inlineRetry.press("Enter");
      await page.getByText("展开后的完整正文结尾", { exact: true }).waitFor();
      await inlineRead.waitFor({ state: "detached" });
      assert.equal(inlineRequests().length, 2);
      pass("直接点按截取标记展开正文，失败后在原位按 Enter 重试");

      await open("会话 B 独立内容");
      fixture.failSession = "switch-a";
      await open("会话 A 结构缓存");
      await button("重新同步会话").waitFor();
      assert.equal(await page.getByText("会话 A 已完整显示", { exact: true }).count(), 1);
      await capture("session-cache-refresh-failure");
      fixture.failSession = "";
      await button("重新同步会话").click();
      await button("重新同步会话").waitFor({ state: "hidden" });
      pass("后台更新失败时保留可读缓存并支持重试");

      // A completed message can change beyond the 16k preview prefix.
      update("switch-a", (session) => ({
        ...session,
        messages: session.messages.map((message) =>
          message.id === "a-reply"
            ? {
                ...message,
                blocks: message.blocks.map((block) =>
                  block.id === "a-long"
                    ? { ...block, text: block.text + "\n\n长正文新版结尾" }
                    : block,
                ),
              }
            : message,
        ),
      }));
      await push();
      await page.getByText("长正文新版结尾", { exact: true }).waitFor();
      assert(
        fixture.requests.filter((request) => request.method === "get_message").length > fullReads,
      );
      pass("正文版本变化时使旧长文缓存失效，前缀相同也能读到新结尾");

      for (const width of [320, 393]) {
        await page.setViewportSize({ width, height: 852 });
        await open("会话 B 独立内容");
        await page.getByText("会话 B 的独立答复", { exact: true }).waitFor();
        await open("会话 A 结构缓存");
        await page.getByText("会话 A 已完整显示", { exact: true }).waitFor();
        await capture(`session-cache-${width}`);
      }
      pass("320 与 393 像素宽度下反复切换保持结构且无横向溢出");

      const measure = () =>
        history.evaluate((node) => {
          const top = node.getBoundingClientRect().top;
          const row = [...node.querySelectorAll('[id^="conversation-message-"]')].find(
            (row) => row.getBoundingClientRect().bottom > top,
          );
          return {
            id: row?.id,
            offset: row ? row.getBoundingClientRect().top - top : null,
            end: node.scrollHeight - node.scrollTop - node.clientHeight,
          };
        });
      await history.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      await page.waitForTimeout(100);
      for (const width of [320, 430, 393]) {
        await page.setViewportSize({ width, height: 760 });
        await page.waitForTimeout(100);
        assert(Math.abs((await measure()).end) < 3, "bottom must survive mobile reflow");
      }
      pass("移动端会话停在底部时改变宽度和可视高度，继续保持底部");

      await history.evaluate((node) => {
        for (const [type, touches] of [
          ["touchstart", [{ clientX: 100, clientY: 200 }]],
          ["touchmove", [{ clientX: 100, clientY: 224 }]],
        ]) {
          const event = new Event(type);
          Object.defineProperty(event, "touches", { value: touches });
          node.dispatchEvent(event);
        }
        node.scrollTop -= 24;
      });
      await latest.waitFor();
      const nearBottom = await measure();
      assert(Math.abs(nearBottom.end - 24) < 3, JSON.stringify(nearBottom));
      const appendOutput = async (text) => {
        update("switch-a", (session) => ({
          ...session,
          messages: session.messages.map((message) =>
            message.id === "a-reply"
              ? {
                  ...message,
                  blocks: [
                    ...message.blocks,
                    { id: text, type: "text", text: (text + "\n\n").repeat(8) },
                  ],
                }
              : message,
          ),
        }));
        await push();
        await page.getByText(text, { exact: true }).first().waitFor();
      };
      await appendOutput("加载期间的新输出");
      const readingNewOutput = await measure();
      assert.equal(readingNewOutput.id, nearBottom.id);
      assert(Math.abs(readingNewOutput.offset - nearBottom.offset) < 3);
      await latest.evaluate((control) => {
        control.addEventListener(
          "click",
          () => {
            const node = document.querySelector('[data-testid="conversation-message-history"]');
            node.scrollTop -= 120;
            // Safari can continue reporting different momentum offsets after the jump.
            for (const [delay, offset] of [
              [40, 210],
              [100, 265],
            ]) {
              setTimeout(() => {
                node.scrollTop = node.scrollHeight - node.clientHeight - offset;
                node.dispatchEvent(new Event("scroll"));
              }, delay);
            }
          },
          { once: true },
        );
      });
      await latest.tap();
      await page.waitForTimeout(180);
      assert(Math.abs(await bottomGap()) < 3, "one press must reach the bottom after momentum");
      await latest.waitFor({ state: "hidden" });
      await appendOutput("回底后的后续输出");
      const following = await measure();
      assert(Math.abs(following.end) < 3, JSON.stringify(following));
      pass("轻微上滑后保持阅读位置，加载期间单击回底并继续跟随后续输出", {
        nearBottomGap: nearBottom.end,
        followingGap: following.end,
      });

      await history.dispatchEvent("wheel", { deltaY: -1 });
      await history.evaluate((node) => {
        const row = node.querySelector("#conversation-message-a-history-28");
        node.scrollTop += row.getBoundingClientRect().top - node.getBoundingClientRect().top - 40;
      });
      await page.waitForTimeout(180);
      const reading = await measure();
      update("switch-a", (session) => ({
        ...session,
        messages: session.messages.map((message, index) =>
          index === session.messages.length - 14
            ? {
                ...message,
                blocks: [{ ...message.blocks[0], text: "上方重新加载的正文。".repeat(200) }],
              }
            : message,
        ),
      }));
      await push();
      await page.getByText("上方重新加载的正文。".repeat(200), { exact: true }).waitFor();
      await page.waitForTimeout(150);
      const refreshed = await measure();
      assert.equal(refreshed.id, reading.id);
      assert(
        Math.abs(refreshed.offset - reading.offset) < 3,
        JSON.stringify({ reading, refreshed }),
      );
      pass("移动端阅读旧消息时，上方正文重新加载保持消息及偏移", { reading, refreshed });
      await capture("mobile-scroll-anchor-stable");

      const anchorText = "停留阅读的这一段正文";
      const anchor = page.getByText(anchorText, { exact: true });
      const inReply = (change) =>
        update("switch-a", (session) => ({
          ...session,
          messages: session.messages.map((message) =>
            message.id === "a-reply" ? { ...message, blocks: change(message.blocks) } : message,
          ),
        }));
      inReply((blocks) => [
        ...blocks,
        { id: "scroll-hydrating-first", type: "text", text: "分批加载的第一段" },
        { id: "scroll-hydrating-second", type: "text", text: "分批加载的第二段" },
        {
          id: "scroll-reading-section",
          type: "text",
          text: Array.from({ length: 32 }, (_, index) =>
            index === 5 ? anchorText : `同一条回复中的段落 ${index}`,
          ).join("\n\n"),
        },
      ]);
      await push();
      await anchor.waitFor();
      await history.dispatchEvent("wheel", { deltaY: -1 });
      await anchor.evaluate((paragraph) => {
        const node = paragraph.closest('[data-testid="conversation-message-history"]');
        node.scrollTop +=
          paragraph.getBoundingClientRect().top - node.getBoundingClientRect().top + 6;
      });
      await latest.waitFor();
      const paragraphOffset = () =>
        anchor.evaluate((paragraph) => {
          const viewport = paragraph.closest('[data-testid="conversation-message-history"]');
          return paragraph.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        });
      const originalOffset = await paragraphOffset();
      const offsets = [];
      for (const [section, name] of [
        ["first", "前面第一段正文已经加载"],
        ["second", "前面第二段正文已经加载"],
        ["first", "前面第一段追加内容已经加载"],
      ]) {
        inReply((blocks) =>
          blocks.map((block) =>
            block.id === `scroll-hydrating-${section}`
              ? { ...block, text: block.text + "\n\n" + `${name}\n\n`.repeat(6) }
              : block,
          ),
        );
        await push();
        await page.getByText(name, { exact: true }).first().waitFor();
        offsets.push(await paragraphOffset());
      }
      assert(
        offsets.every((offset) => Math.abs(offset - originalOffset) < 3),
        JSON.stringify({
          originalOffset,
          offsets,
        }),
      );
      await latest.click();
      assert((await measure()).end < 3);
      pass("同一条长回复的前置正文分三次补载，停留段落保持原位", { originalOffset, offsets });
    }
    globalThis.__mobileSmoke.artifactHTML = "<html><body><h1>产物预览</h1></body></html>";
    globalThis.__mobileSmoke.artifactFiles = {
      "first.html": "<html><body><h1>第一轮网页</h1></body></html>",
      "second.html": "<html><body><h1>第二轮网页</h1></body></html>",
      "review.html": "<html><body><h1>第二轮审查</h1></body></html>",
    };
    const artifactMessage = (id, role, text, runId) => ({
      id,
      role,
      name: role === "user" ? "你" : "Agent",
      status: "completed",
      time: Date.now(),
      runId,
      blocks: [{ id: id + "-text", type: "text", text }],
    });
    update("switch-b", (session) => ({
      ...session,
      directory: "/qa/artifacts",
      messages: [
        artifactMessage("file-user-a", "user", "整理最初的网页方案"),
        artifactMessage("file-a", "assistant", "[第一轮网页](first.html)", "file-run-a"),
        artifactMessage("file-user-b", "user", "完善网页并提供审查"),
        artifactMessage("file-b-part", "assistant", "正在完善网页。", "file-run-b"),
        artifactMessage("file-steer", "user", "补充对照说明"),
        artifactMessage(
          "file-b",
          "assistant",
          "[第二轮网页](second.html) [审查](review.html)",
          "file-run-b",
        ),
      ],
    }));
    await push();
    await open("会话 B 独立内容");
    await button("查看产物 second.html").click();
    await page
      .frameLocator('iframe[title="second.html"]')
      .getByRole("heading", { name: "第二轮网页", exact: true })
      .waitFor();
    await waitForArtifactPreview(page);
    const artifact = page.getByTestId("mobile-artifact-preview");
    const [surface, header, body] = await Promise.all(
      [
        artifact,
        artifact.getByTestId("mobile-artifact-header"),
        artifact.getByTestId("mobile-artifact-content"),
      ].map((node) => node.boundingBox()),
    );
    assert(Math.abs(header.y - surface.y) <= 1, "the web preview has no fixed top spacer");
    assert(body.y - header.y <= 105, "the artifact starts directly below the compact toolbar");
    const bounds = await page.locator('iframe[title="second.html"]').boundingBox();
    const frameWidth = await page
      .frameLocator('iframe[title="second.html"]')
      .locator("html")
      .evaluate(() => innerWidth);
    const gestureWidth = Math.min(bounds.width, frameWidth);
    const distance = Math.min(140, gestureWidth * 0.45);
    const touchInput = page.context().browser().browserType().name() === "chromium";
    if (touchInput)
      await artifactTouch(page, {
        x: bounds.x + gestureWidth * 0.75,
        y: bounds.y + 130,
        dx: -distance,
      });
    else await button("下一个产物").click();
    await page
      .frameLocator('iframe[title="review.html"]')
      .getByRole("heading", { name: "第二轮审查", exact: true })
      .waitFor();
    if (touchInput)
      await artifactTouch(page, {
        x: bounds.x + gestureWidth * 0.25,
        y: bounds.y + 130,
        dx: distance,
      });
    else await button("上一个产物").click();
    await page
      .frameLocator('iframe[title="second.html"]')
      .getByRole("heading", { name: "第二轮网页", exact: true })
      .waitFor();
    pass(
      touchInput
        ? "真实触摸穿过 sandbox iframe，左右滑动切换相邻网页产物"
        : "前后按钮切换相邻网页产物",
    );
    await button("查看全部会话产物").click();
    await page.getByText("第 1 轮 · 1 个产物", { exact: true }).waitFor();
    await page.getByText("第 2 轮 · 2 个产物", { exact: true }).waitFor();
    await capture("mobile-artifact-groups");
    await button("切换产物 first.html").click();
    await page
      .frameLocator('iframe[title="first.html"]')
      .getByRole("heading", { name: "第一轮网页", exact: true })
      .waitFor();
    const crossRound = fixture.requests.filter(
      (request) => request.method === "get_message_artifact" && request.args.path === "first.html",
    );
    assert(
      crossRound.length > 0 && crossRound.every((request) => request.args.messageId === "file-a"),
    );
    await button("查看全部会话产物").click();
    await page.getByRole("textbox", { name: "搜索会话产物" }).fill("review.html");
    assert.equal(await button("切换产物 first.html").count(), 0);
    await button("切换产物 review.html").click();
    await page
      .frameLocator('iframe[title="review.html"]')
      .getByRole("heading", { name: "第二轮审查", exact: true })
      .waitFor();
    await capture("mobile-artifact-preview");
    await button("关闭产物预览").click();
    pass("移动端同一预览内切换产物、按轮次浏览和搜索，跨轮请求携带正确消息归属");
    evidence.passed = true;
    evidence.transferBytes = fixture.responses
      .filter((response) => response.method === "view_session")
      .map(({ args, bytes, unchanged }) => ({ sessionId: args.sessionId, bytes, unchanged }));
  } catch (error) {
    evidence.error = String(error);
    await capture("session-cache-failure");
    await writeFile(join(output, "session-cache-failure.html"), await page.content());
    throw error;
  } finally {
    await writeFile(join(output, "session-switch-result.json"), JSON.stringify(evidence, null, 2));
  }
}
