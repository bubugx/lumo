import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifyConversationLayout(page, output) {
  const evidence = { checks: [], frameSamples: [], passed: false };
  const viewport = page.locator(".conversation-scroll").first();
  const pass = (name, details = {}) => {
    evidence.checks.push({ name, ...details });
    console.log("PASS", name, JSON.stringify(details));
  };
  const drag = async (label, dx) => {
    const separator = page.getByRole("separator", { name: label, exact: true });
    const rect = await separator.boundingBox();
    assert(rect && rect.width >= 5, `${label} needs a usable hit area`);
    const before = Number(await separator.getAttribute("aria-valuenow"));
    await page.mouse.move(rect.x + rect.width / 2, rect.y + Math.min(100, rect.height / 2));
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 2 + dx, rect.y + Math.min(100, rect.height / 2), {
      steps: 12,
    });
    await page.mouse.up();
    const after = Number(await separator.getAttribute("aria-valuenow"));
    assert(Math.abs(after - before) > 30, JSON.stringify({ label, before, after }));
    assert.equal(await page.locator(".resize-shield").count(), 0);
    return { before, after };
  };
  try {
    await page.evaluate(() => {
      const hub = window.__qa.hub;
      const base = hub.getState().sessions[0];
      const messages = Array.from({ length: 241 }, (_, i) => ({
        id: `layout-${i}`,
        role: i % 2 ? "assistant" : "user",
        name: i % 2 ? "Agent" : "你",
        time: 1000 + i,
        status: "completed",
        runId: i % 2 ? `layout-run-${i}` : undefined,
        blocks: [
          {
            id: `layout-text-${i}`,
            type: "text",
            text:
              `消息 ${i}\n\n` +
              "尺寸变化后仍应停留在原来的阅读位置。".repeat(15 + (i % 6)) +
              "\n\n" +
              "这是第二段，用于触发宽度变化后的文本重排。".repeat(10),
          },
        ],
      }));
      messages.push({
        id: "layout-live",
        role: "assistant",
        name: "Agent",
        time: 2000,
        status: "thinking",
        runId: "layout-live",
        blocks: [{ id: "live", type: "text", text: "正在继续输出。" }],
      });
      hub.getState().update({
        activeSession: "layout-qa",
        tool: null,
        page: "workbench",
        sessions: [{ ...base, id: "layout-qa", status: "thinking", messages }],
      });
    });
    await page.locator("#message-layout-live").waitFor();
    await page.waitForTimeout(150);
    const sample = async (label, mutate, mode = "bottom", anchor) => {
      await page.evaluate(
        ({ label, mode, anchor }) => {
          window.__layoutFrames = [];
          window.__layoutSampling = true;
          // ResizeObserver reconciles layout before paint; sample after that phase.
          const tick = () =>
            setTimeout(() => {
              if (!window.__layoutSampling) return;
              const el = document.querySelector(".conversation-scroll");
              const row = anchor && document.getElementById(anchor.id);
              window.__layoutFrames.push({
                label,
                mode,
                top: el.scrollTop,
                end: el.scrollHeight - el.scrollTop - el.clientHeight,
                offset: row
                  ? row.getBoundingClientRect().top - el.getBoundingClientRect().top
                  : null,
              });
              requestAnimationFrame(tick);
            }, 0);
          requestAnimationFrame(tick);
        },
        { label, mode, anchor },
      );
      await mutate();
      await page.waitForTimeout(260);
      const frames = await page.evaluate(() => {
        window.__layoutSampling = false;
        return window.__layoutFrames;
      });
      evidence.frameSamples.push(...frames);
      if (mode === "bottom")
        assert(
          Math.max(...frames.map((f) => Math.abs(f.end))) <= 3,
          `${label}: ${JSON.stringify(frames)}`,
        );
      else
        assert(
          Math.max(...frames.map((f) => Math.abs((f.offset ?? Infinity) - anchor.offset))) <= 3,
          `${label}: ${JSON.stringify({ anchor, frames })}`,
        );
    };
    for (const width of [420, 660, 480]) {
      await sample(`bottom-open-${width}`, () =>
        page.evaluate(
          (width) => window.__qa.hub.getState().update({ tool: "browser", toolWidth: width }),
          width,
        ),
      );
      await sample(`bottom-close-${width}`, () =>
        page.evaluate(() => window.__qa.hub.getState().update({ tool: null })),
      );
    }
    await sample("bottom-viewport-resize", () =>
      page.setViewportSize({ width: 1120, height: 800 }),
    );
    await sample("bottom-real-open", () =>
      page.getByRole("button", { name: "展开工具面板", exact: true }).click(),
    );
    await sample("bottom-real-drag", () => drag("调整工具面板宽度", 90));
    await sample("bottom-real-close", () =>
      page.getByRole("button", { name: "收起工具面板", exact: true }).click(),
    );
    pass("长会话在底部实际点击开关工具、鼠标拖动面板、改变窗口尺寸，逐帧保持底部");

    await viewport.evaluate((el) => (el.scrollTop = el.scrollHeight * 0.55));
    await page.waitForTimeout(150);
    const anchor = await viewport.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const row = [...el.querySelectorAll(".messages > .message")].find(
        (row) => row.getBoundingClientRect().bottom > top,
      );
      return { id: row.id, offset: row.getBoundingClientRect().top - top };
    });
    await sample(
      "reading-open-tools",
      () =>
        page.evaluate(() => window.__qa.hub.getState().update({ tool: "browser", toolWidth: 470 })),
      "reading",
      anchor,
    );
    await sample(
      "reading-close-tools",
      () => page.evaluate(() => window.__qa.hub.getState().update({ tool: null })),
      "reading",
      anchor,
    );
    await sample(
      "reading-stream-and-expand-above",
      () =>
        page.evaluate((anchor) => {
          const hub = window.__qa.hub;
          const session = hub.getState().sessions[0];
          const index = session.messages.findIndex((m) => `message-${m.id}` === anchor.id);
          hub.setState({
            sessions: [
              {
                ...session,
                messages: session.messages.map((m, i) =>
                  i === index - 1 || i === session.messages.length - 1
                    ? {
                        ...m,
                        blocks: [
                          {
                            ...m.blocks[0],
                            text: m.blocks[0].text + "\n\n" + "后台补充加载的内容。".repeat(120),
                          },
                        ],
                      }
                    : m,
                ),
              },
            ],
          });
        }, anchor),
      "reading",
      anchor,
    );
    await sample(
      "reading-real-open",
      () => page.getByRole("button", { name: "展开工具面板", exact: true }).click(),
      "reading",
      anchor,
    );
    await page.evaluate(() => {
      window.__layoutStream = setInterval(() => {
        const hub = window.__qa.hub;
        const session = hub.getState().sessions[0];
        hub.setState({
          sessions: [
            {
              ...session,
              messages: session.messages.map((message) =>
                message.id === "layout-live"
                  ? {
                      ...message,
                      blocks: [
                        { ...message.blocks[0], text: message.blocks[0].text + " 新的输出。" },
                      ],
                    }
                  : message,
              ),
            },
          ],
        });
      }, 25);
    });
    try {
      await sample(
        "reading-real-drag-stream",
        () => drag("调整工具面板宽度", 80),
        "reading",
        anchor,
      );
    } finally {
      await page.evaluate(() => clearInterval(window.__layoutStream));
    }
    await sample(
      "reading-real-close",
      () => page.getByRole("button", { name: "收起工具面板", exact: true }).click(),
      "reading",
      anchor,
    );
    pass("阅读历史时实际拖拽、上方正文补齐及持续输出保持可见消息偏移", anchor);
    await page.screenshot({ path: join(output, "conversation-reading-stable.png") });
    await page.getByRole("button", { name: "滚动到最新消息", exact: true }).click();
    await sample("resume-follow", () =>
      page.evaluate(() => {
        const hub = window.__qa.hub,
          s = hub.getState().sessions[0];
        hub.setState({
          sessions: [
            {
              ...s,
              messages: s.messages.map((m) =>
                m.id === "layout-live"
                  ? {
                      ...m,
                      blocks: [
                        { ...m.blocks[0], text: m.blocks[0].text + "\n\n后续输出。".repeat(60) },
                      ],
                    }
                  : m,
              ),
            },
          ],
        });
      }),
    );
    pass("点击回到最新后继续跟随新增输出");

    await page.setViewportSize({ width: 1440, height: 950 });
    await page.evaluate(() => {
      const hub = window.__qa.hub,
        s = hub.getState().sessions[0];
      const make = (id, role, text, runId) => ({
        id,
        role,
        name: role === "user" ? "你" : "Agent",
        time: Date.now(),
        status: "completed",
        runId,
        blocks: [{ id: id + "-text", type: "text", text }],
      });
      window.__qaArtifactTexts = {
        "first.md": "# 第一轮方案\n\n这是第一轮的产物。",
        "second.md": "# 第二轮方案\n\n这是第二轮的第一个产物。",
        "review.md": "# 第二轮审查\n\n这是第二轮的另一个产物。",
      };
      window.__qaSourceTexts = {
        "source-old": "# 最初上传资料\n\n这是较早上传的资料。",
        "source-new": "# 最新上传资料\n\n这是最新上传的资料。",
      };
      const longPrompt =
        "完善方案并交付审查说明：" + "需要保留单行显示，较长的对话内容应当省略。".repeat(16);
      const messages = [
        {
          ...make("a-user", "user", "整理最初的设计方案"),
          attachments: [
            {
              id: "source-old",
              name: "older-source.md",
              mime: "text/markdown",
              size: 256,
              path: "/qa/older-source.md",
            },
          ],
        },
        make("a-result", "assistant", "[最初方案](first.md)", "a-run"),
        {
          ...make("b-user", "user", longPrompt),
          attachments: [
            {
              id: "source-new",
              name: "newer-source.md",
              mime: "text/markdown",
              size: 256,
              path: "/qa/newer-source.md",
            },
          ],
        },
        make("b-part", "assistant", "[完善方案](second.md)", "b-run"),
        make("b-result", "assistant", "[审查说明](review.md)", "b-run"),
      ];
      hub.getState().update({
        activeSession: "artifact-qa",
        toolWidth: 760,
        tool: null,
        sessions: [{ ...s, id: "artifact-qa", status: "completed", messages }],
      });
    });
    await page
      .locator("#message-b-result .message-artifact-card")
      .filter({ hasText: "second.md" })
      .click();
    const list = page.getByLabel("按对话轮次分组的产物");
    await list.waitFor();
    assert.equal(await list.locator("section").count(), 2);
    assert.equal(await list.getByRole("button").count(), 3);
    assert.deepEqual(await list.locator("section > header > strong").allTextContents(), [
      "第 2 轮",
      "第 1 轮",
    ]);
    assert.deepEqual(
      await list.getByRole("button").evaluateAll((nodes) => nodes.map((node) => node.title)),
      ["review.md", "second.md", "first.md"],
    );
    const summary = await list
      .locator("section > header > small")
      .first()
      .evaluate((node) => {
        const css = getComputedStyle(node);
        return {
          width: node.clientWidth,
          scroll: node.scrollWidth,
          height: node.getBoundingClientRect().height,
          lineHeight: parseFloat(css.lineHeight),
          overflow: css.overflow,
          ellipsis: css.textOverflow,
          whiteSpace: css.whiteSpace,
        };
      });
    assert(
      summary.scroll > summary.width &&
        summary.height <= summary.lineHeight + 1 &&
        summary.ellipsis === "ellipsis" &&
        summary.whiteSpace === "nowrap",
      JSON.stringify(summary),
    );
    pass("轮次和轮内文件倒序，长摘要保持单行并显示省略", summary);
    const resized = await drag("调整产物与来源列表宽度", -90);
    pass("右侧文件列表通过实际鼠标拖动调整宽度", resized);
    await list.getByRole("button", { name: /review.md/ }).click();
    await page.getByRole("heading", { name: "第二轮审查", exact: true }).waitFor();
    await list.getByRole("button", { name: /first.md/ }).click();
    await page.getByRole("heading", { name: "第一轮方案", exact: true }).waitFor();
    assert.equal(await page.locator(".workspace-file-tabs [role=tab]").count(), 3);
    await page.getByRole("textbox", { name: "搜索会话产物" }).fill("审查");
    assert.equal(await list.locator("section").count(), 1);
    await page.getByRole("textbox", { name: "搜索会话产物" }).fill("不存在的产物");
    await page.getByText("没有匹配的产物", { exact: true }).waitFor();
    await page.getByRole("textbox", { name: "搜索会话产物" }).fill("");
    await list.getByRole("button", { name: /review.md/ }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "第二轮审查", exact: true }).waitFor();
    await page
      .getByRole("tablist", { name: "文件列表范围" })
      .getByRole("tab", { name: "文件", exact: true })
      .click();
    await page
      .locator("#message-b-result .message-artifact-card")
      .filter({ hasText: "review.md" })
      .click();
    await list.waitFor();
    await page.getByRole("heading", { name: "第二轮审查", exact: true }).waitFor();
    pass("点击产物自动展开集中列表，跨轮切换、多段答复合并、搜索、空态及键盘操作通过");
    const modes = page.getByRole("tablist", { name: "文件列表范围" });
    await modes.getByRole("tab", { name: "来源", exact: true }).click();
    const sources = page.getByLabel("来源列表", { exact: true });
    assert.deepEqual(
      await sources.getByRole("button").evaluateAll((nodes) => nodes.map((node) => node.title)),
      ["newer-source.md", "older-source.md"],
    );
    await page
      .getByLabel("来源预览", { exact: true })
      .getByRole("heading", { name: "最新上传资料" })
      .waitFor();
    await sources.getByRole("button", { name: /older-source.md/ }).click();
    await page
      .getByLabel("来源预览", { exact: true })
      .getByRole("heading", { name: "最初上传资料" })
      .waitFor();
    await page.screenshot({ path: join(output, "conversation-sources-light.png") });
    await modes.getByRole("tab", { name: "产物", exact: true }).click();
    await page.getByRole("heading", { name: "第二轮审查", exact: true }).waitFor();
    await modes.getByRole("tab", { name: "产物", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await page
      .getByLabel("来源预览", { exact: true })
      .getByRole("heading", { name: "最初上传资料" })
      .waitFor();
    await page.getByRole("textbox", { name: "搜索来源", exact: true }).fill("不存在");
    await page.getByText("没有匹配的来源", { exact: true }).waitFor();
    await modes.getByRole("tab", { name: "产物", exact: true }).click();
    await page.getByRole("heading", { name: "第二轮审查", exact: true }).waitFor();
    await page.getByRole("button", { name: "预览附件 newer-source.md", exact: true }).click();
    await page
      .getByLabel("来源预览", { exact: true })
      .getByRole("heading", { name: "最新上传资料" })
      .waitFor();
    const dockState = await page.evaluate(() =>
      window.__qa.dock
        .getState()
        .tabs.filter((tab) => tab.sessionId === "artifact-qa")
        .map((tab) => tab.kind),
    );
    assert.equal(dockState.filter((kind) => kind === "files").length, 1);
    assert.equal(dockState.filter((kind) => kind === "sources").length, 0);
    await modes.getByRole("tab", { name: "产物", exact: true }).click();
    pass("来源与产物在同一个查看器通过标签切换，保留选中项，附件入口复用查看器，支持搜索和键盘");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((theme) => {
        window.__qa.theme.getState().set({ mode: theme });
      }, theme);
      await page.waitForTimeout(240);
      await page.screenshot({ path: join(output, `conversation-artifacts-${theme}.png`) });
    }
    await page.evaluate(() => {
      const hub = window.__qa.hub,
        s = hub.getState().sessions[0];
      hub.getState().update({
        activeSession: "separate-qa",
        sessions: [...hub.getState().sessions, { ...s, id: "separate-qa", messages: [] }],
      });
    });
    assert.equal(await page.getByLabel("按对话轮次分组的产物").isVisible(), false);
    pass("切换会话后产物列表与原会话隔离");
    evidence.passed = true;
  } finally {
    await writeFile(
      join(output, "conversation-layout-result.json"),
      JSON.stringify(evidence, null, 2),
    );
  }
}
