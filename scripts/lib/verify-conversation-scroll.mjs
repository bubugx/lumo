import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PNG } from "pngjs";

export async function verifyConversationScroll(page, output) {
  await page.evaluate(() => {
    const hub = window.__qa.hub;
    const base = hub.getState().sessions[0];
    const messages = Array.from({ length: 320 }, (_, i) => ({
      id: "scroll-" + i,
      role: i % 2 ? "assistant" : "user",
      name: i % 2 ? "Codex" : "你",
      agentId: "codex",
      time: Date.now() + i,
      status: "completed",
      runId: i % 2 ? "scroll-run-" + i : undefined,
      blocks: [
        {
          id: "text-" + i,
          type: "text",
          text:
            `历史记录 ${i}\n\n` +
            "这一段验证快速滚动时历史消息仍然存在，阅读旧回复时新的输出不会抢走滚动位置。\n\n".repeat(
              (i % 3) + 1,
            ) +
            (i % 4 === 1
              ? "| 检查项 | 结果 |\n| --- | --- |\n| 数据加载 | 完成 |\n| 历史消息 | 保留 |\n\n```ts\nconst answer = 42;\nconsole.log(answer);\n```"
              : ""),
        },
      ],
    }));
    messages.push({
      id: "scroll-live",
      role: "assistant",
      name: "Codex",
      agentId: "codex",
      time: Date.now(),
      status: "thinking",
      runId: "scroll-live",
      blocks: [{ id: "live-text", type: "text", text: "持续输出" }],
    });
    hub.getState().update({
      activeSession: "scroll-qa",
      page: "workbench",
      sessions: [{ ...base, id: "scroll-qa", status: "thinking", messages }],
    });
  });
  await page.locator("#message-scroll-320, #message-scroll-live").first().waitFor();
  assert.equal(
    await page.evaluate(() => window.__qa.hub.getState().sessions[0].messages.length),
    321,
  );
  // Opening a chat mounts the latest exchange. Jumping to an unmounted part
  // must load that part without growing the rendered history permanently.
  await page.waitForTimeout(500);
  assert(
    (await page.locator(".messages>.message").count()) < 100,
    "opening must not eagerly drain history",
  );
  for (let i = 0; i < 32 && !(await page.locator("#message-scroll-0").count()); i++) {
    await page.locator(".conversation-scroll").evaluate((el) => (el.scrollTop = 0));
    await page.waitForTimeout(100);
  }
  await page.locator("#message-scroll-0").waitFor();
  assert.ok((await page.locator(".messages>.message").count()) < 100);
  await page.locator(".conversation-scroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  await page.waitForTimeout(100);
  const anchorId = await page.locator(".conversation-scroll").evaluate((el) => {
    const viewport = el.getBoundingClientRect();
    return [...el.querySelectorAll(".message")].find((message) => {
      const rect = message.getBoundingClientRect();
      return rect.bottom > viewport.top && rect.top < viewport.bottom;
    })?.id;
  });
  assert(anchorId, "must have a visible reading anchor");
  const before = await page.locator("#" + anchorId).boundingBox();
  await page.waitForTimeout(150);
  const after = await page.locator("#" + anchorId).boundingBox();
  assert.ok(
    Math.abs(after.y - before.y) < 3,
    `后台预渲染不应改变阅读锚点 ${anchorId}: ${before.y} -> ${after.y}`,
  );
  await page.evaluate(() => window.__qa.revealHistoryMessage("scroll-qa", "scroll-0"));
  await page.locator("#message-scroll-0").waitFor({ state: "visible" });
  await page.waitForFunction(() => {
    const target = document.getElementById("message-scroll-0").getBoundingClientRect();
    const viewport = document.querySelector(".conversation-scroll").getBoundingClientRect();
    return target.bottom > viewport.top && target.top < viewport.bottom;
  });
  await page.evaluate(() => {
    const first = document.querySelector("#message-scroll-0 .markdown");
    const second = document.querySelector("#message-scroll-1 .markdown");
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(second, second.childNodes.length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  const selection = page.getByRole("group", { name: "引用所选对话" });
  await selection.waitFor();
  await selection.getByRole("button", { name: "添加到对话" }).click();
  await page.getByRole("group", { name: "引用", exact: true }).waitFor();
  await page.locator(".conversation-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    window.__scrollFrames = [];
    window.__lastFrame = 0;
    window.__mountedPeak = 0;
    window.__recording = true;
    window.__scrollUpdates = 0;
    const sample = (time) => {
      if (!window.__recording) return;
      if (window.__lastFrame) window.__scrollFrames.push(time - window.__lastFrame);
      window.__lastFrame = time;
      window.__mountedPeak = Math.max(
        window.__mountedPeak,
        document.querySelectorAll(".messages>.message").length,
      );
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    window.__scrollTimer = setInterval(() => {
      const hub = window.__qa.hub;
      const s = hub.getState().sessions[0];
      const last = s.messages.at(-1);
      hub.setState({
        sessions: [
          {
            ...s,
            messages: [
              ...s.messages.slice(0, -1),
              {
                ...last,
                blocks: [
                  {
                    ...last.blocks[0],
                    text: last.blocks[0].text + " 新输出。",
                  },
                ],
              },
            ],
          },
        ],
      });
      window.__scrollUpdates++;
    }, 30);
  });
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await page.locator(".conversation-scroll").hover();
  let minInk = Infinity;
  try {
    for (let i = 0; i < 24; i++) {
      await page.mouse.wheel(0, (Math.floor(i / 6) % 2 ? -1 : 1) * 2200);
      if (i % 6 === 5) {
        const clip = await page.locator(".conversation-scroll").boundingBox();
        const bytes = await page.screenshot({ clip });
        const png = PNG.sync.read(bytes);
        let ink = 0;
        for (let y = 40; y < png.height - 40; y++)
          for (let x = 80; x < png.width - 80; x++) {
            const j = (y * png.width + x) * 4;
            if (png.data[j] < 160 && png.data[j + 1] < 160 && png.data[j + 2] < 160) ink++;
          }
        minInk = Math.min(minInk, ink);
        assert.ok(ink > 300, "历史区截图应有实际绘制文字，不能是纯白块");
        await writeFile(resolve(output, `scroll-${i}.png`), bytes);
      }
    }
    // Stop away from the bottom, then verify incoming output preserves scrollback.
    await page
      .locator(".conversation-scroll")
      .evaluate((el) => (el.scrollTop = el.scrollHeight / 3));
    await page.waitForTimeout(150);
    // Virtual spacers change height as rows are measured. Compare the text the
    // reader sees, sampling its position and the stream counter in the same frame.
    const readPosition = () =>
      page.locator(".conversation-scroll").evaluate((el) => {
        const { top, bottom } = el.getBoundingClientRect();
        const row = [...el.querySelectorAll(".messages > .message")].find((item) => {
          const rect = item.getBoundingClientRect();
          return rect.bottom > top && rect.top < bottom;
        });
        return {
          anchor: row?.id,
          offset: row?.getBoundingClientRect().top - top,
          updates: window.__scrollUpdates,
          distanceToEnd: el.scrollHeight - el.scrollTop - el.clientHeight,
        };
      });
    const reading = await readPosition();
    assert.ok(reading.anchor && reading.distanceToEnd > 500, JSON.stringify(reading));
    await page.waitForTimeout(250);
    const stopped = await readPosition();
    assert.ok(stopped.updates > reading.updates, "阅读历史期间应有新输出");
    assert.ok(
      stopped.anchor === reading.anchor && Math.abs(stopped.offset - reading.offset) < 2,
      "阅读历史时不能被新输出拖回底部 " + JSON.stringify({ reading, stopped }),
    );
    assert.equal(await page.locator("#message-scroll-0").count(), 0);
    assert.ok((await page.locator(".messages>.message").count()) < 100);
    await page.getByRole("button", { name: "滚动到最新消息", exact: true }).click();
    await page.waitForFunction(() => {
      const el = document.querySelector(".conversation-scroll");
      return el.scrollHeight - el.scrollTop - el.clientHeight < 45;
    });
    await page.locator("#message-scroll-live").waitFor();
  } finally {
    await page.evaluate(() => {
      clearInterval(window.__scrollTimer);
      window.__recording = false;
    });
    await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  }
  const metrics = await page.evaluate(() => {
    const frames = window.__scrollFrames.sort((a, b) => a - b);
    return {
      samples: frames.length,
      p95FrameMs: frames[Math.floor(frames.length * 0.95)],
      maxFrameMs: frames.at(-1),
      streamUpdates: window.__scrollUpdates,
      mountedPeak: window.__mountedPeak,
    };
  });
  await writeFile(
    resolve(output, "scroll-performance.json"),
    JSON.stringify(
      {
        environment:
          "Chromium, 4x CPU throttle, 320 mixed history messages + live output every 30ms",
        ...metrics,
        minInk,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS 快速双向滚动、4x CPU 限速与持续输出下保持阅读位置，限定历史挂载数量且截图有实际文字",
    JSON.stringify(metrics),
  );
  await page.evaluate(() => {
    const hub = window.__qa.hub;
    const session = hub.getState().sessions[0];
    hub.setState({
      sessions: [{ ...session, id: "other-session" }],
      activeSession: "other-session",
    });
  });
  await page.waitForFunction(() => {
    const count = document.querySelectorAll(".messages>.message").length;
    return count >= 16 && count < 100;
  });
  await page.evaluate(() => {
    const hub = window.__qa.hub;
    const session = hub.getState().sessions[0];
    hub.setState({ sessions: [{ ...session, messages: session.messages.slice(0, 2) }] });
  });
  await page.waitForFunction(() => document.querySelectorAll(".messages>.message").length === 2);
  console.log(
    "PASS 历史首屏按视口分批渲染、完整状态保留、向前展开保持锚点、来源跳转自动展开、切换与回滚缩短",
  );
}
