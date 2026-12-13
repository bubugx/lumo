import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
export async function verifyStreamingLayout(page, root) {
  await page.evaluate(() => {
    const hub = window.__qa.hub;
    const s = hub.getState().sessions.find((s) => s.id === hub.getState().activeSession);
    const time = Date.now();
    const history = Array.from({ length: 8 }, (_, i) => ({
      id: "stable-history-" + i,
      role: i % 2 ? "assistant" : "user",
      name: "测试",
      time: i,
      status: "completed",
      blocks: [{ id: "h-" + i, type: "text", text: "历史背景和已确认约定。\n\n".repeat(6) }],
    }));
    const live = {
      id: "stream-layout",
      role: "assistant",
      name: "架构师",
      time,
      status: "thinking",
      blocks: [
        {
          id: "stream-text",
          type: "text",
          text: "## 宿主能力核实表\n\n| 能力 | 证据与边界 |\n| --- | --- |\n",
        },
      ],
    };
    hub.getState().update({
      sessions: hub
        .getState()
        .sessions.map((x) =>
          x.id === s.id ? { ...x, status: "thinking", messages: [...history, live] } : x,
        ),
    });
  });
  await page.locator("#message-stream-layout").waitFor();
  await page.waitForTimeout(200);
  await page.locator(".conversation-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.evaluate(() => {
    window.__layoutSamples = [];
    window.__sampling = true;
    const sample = () => {
      if (!window.__sampling) return;
      const el = document.querySelector(".conversation-scroll"),
        message = document.querySelector("#message-stream-layout"),
        table = message?.querySelector("table");
      if (el && table && table.rows.length >= 4)
        window.__layoutSamples.push({
          height: el.scrollHeight,
          top: el.scrollTop,
          distance: el.scrollHeight - el.clientHeight - el.scrollTop,
          tableHeight: table.getBoundingClientRect().height,
          columnWidth: table.rows[0].cells[0].getBoundingClientRect().width,
          rawTail: !!message.querySelector(".markdown-pending")?.textContent.trim(),
          composerTop: document.querySelector(".composer-area").getBoundingClientRect().top,
        });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    const full = Array.from(
      { length: 24 },
      (_, i) =>
        `| 能力 ${i} | ${"核对实际接口、资源授权、异常和验证证据。".repeat((i % 4) + 1)} |\n`,
    ).join("");
    let at = 0;
    window.__streamDone = new Promise((done) => {
      const timer = setInterval(() => {
        const hub = window.__qa.hub;
        const s = hub.getState().sessions.find((s) => s.id === hub.getState().activeSession);
        at = Math.min(full.length, at + 11);
        hub.setState({
          sessions: hub.getState().sessions.map((x) =>
            x.id === s.id
              ? {
                  ...x,
                  messages: x.messages.map((m) =>
                    m.id === "stream-layout"
                      ? {
                          ...m,
                          blocks: [
                            {
                              ...m.blocks[0],
                              text:
                                "## 宿主能力核实表\n\n| 能力 | 证据与边界 |\n| --- | --- |\n" +
                                full.slice(0, at),
                            },
                          ],
                        }
                      : m,
                  ),
                }
              : x,
          ),
        });
        if (at >= full.length) {
          clearInterval(timer);
          done();
        }
      }, 14);
    });
  });
  await page.evaluate(() => window.__streamDone);
  await page.waitForTimeout(350);
  assert(
    (await page.locator("#message-stream-layout").innerText()).includes("能力 23"),
    "final streamed row missing",
  );
  const report = await page.evaluate(() => {
    window.__sampling = false;
    const samples = window.__layoutSamples;
    let heightDrops = 0,
      backwardScrolls = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i].height < samples[i - 1].height - 2) heightDrops++;
      if (samples[i].top < samples[i - 1].top - 2) backwardScrolls++;
    }
    return {
      samples: samples.length,
      heightDrops,
      backwardScrolls,
      rawTailFrames: samples.filter((s) => s.rawTail).length,
      columnWidthRange:
        Math.max(...samples.map((s) => s.columnWidth)) -
        Math.min(...samples.map((s) => s.columnWidth)),
      composerTopRange:
        Math.max(...samples.map((s) => s.composerTop)) -
        Math.min(...samples.map((s) => s.composerTop)),
      finalDistance: samples.at(-1)?.distance,
    };
  });
  await writeFile(resolve(root, "streaming-layout-samples.json"), JSON.stringify(report, null, 2));
  assert(report.samples > 20);
  assert.equal(report.rawTailFrames, 0);
  assert.equal(report.heightDrops, 0);
  assert.equal(report.backwardScrolls, 0);
  assert(report.columnWidthRange < 1);
  assert(report.composerTopRange < 1);
  assert(Math.abs(report.finalDistance) < 3);
  // Reading older content must stay fixed while newer Markdown grows below it.
  await page
    .locator(".conversation-scroll")
    .evaluate((el) => (el.scrollTop = el.scrollHeight * 0.25));
  await page.waitForTimeout(150);
  const anchor = await page.locator(".conversation-scroll").evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const node = [...el.querySelectorAll(".message")].find(
      (n) => n.getBoundingClientRect().bottom > top,
    );
    return { id: node.id, y: node.getBoundingClientRect().top };
  });
  for (let i = 0; i < 20; i++) {
    await page.evaluate(() => {
      const hub = window.__qa.hub;
      hub.setState({
        sessions: hub.getState().sessions.map((s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === "stream-layout"
              ? {
                  ...m,
                  blocks: [
                    { ...m.blocks[0], text: m.blocks[0].text + "\n\n后续检查保持真实证据。" },
                  ],
                }
              : m,
          ),
        })),
      });
    });
    await page.waitForTimeout(25);
  }
  const after = await page.locator("#" + anchor.id).boundingBox();
  report.readingAnchorDrift = Math.abs(after.y - anchor.y);
  assert(report.readingAnchorDrift < 3);
  await page.screenshot({ path: resolve(root, "streaming-layout.png") });
  await writeFile(
    resolve(root, "streaming-layout-result.json"),
    JSON.stringify({ passed: true, ...report }, null, 2),
  );
  console.log("PASS stable streaming table and preserved scrollback", report);
}
