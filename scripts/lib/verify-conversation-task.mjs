import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export async function verifyConversationTask(page, output, baseUrl) {
  const evidence = {
    environment: "Chrome + production App; native task and agent boundaries use fixtures",
    checks: [],
    scroll: [],
  };
  const check = (label, value) => {
    assert.ok(value, label);
    evidence.checks.push(label);
    console.log("PASS", label);
  };
  await page.setViewportSize({ width: 1728, height: 980 });
  await page.goto(`${baseUrl}/?conversation-task-demo=1`);
  await page.waitForFunction(
    () => window.__qa.hub.getState().ready && window.__qa.inbox.getState().page.items.length,
  );
  await page.evaluate(() =>
    window.__qa.hub
      .getState()
      .update({ petEnabled: false, activityFloatEnabled: true, tool: null }),
  );
  const entry = page.locator(".execution-float .conversation-task-link button");
  const panel = page.locator(".task-inbox-panel");
  const detail = panel.getByRole("region", { name: "任务详情", exact: true });
  const contentTab = (name) =>
    detail.getByRole("group", { name: "任务详情内容" }).getByRole("button", { name, exact: true });
  const capture = async (reading) => {
    const latest = page.getByRole("button", { name: "滚动到最新消息", exact: true });
    if (!reading && (await latest.isVisible())) await latest.click();
    if (reading) {
      await page.locator(".conversation-scroll").first().hover();
      await page.mouse.wheel(0, -900);
    }
    await page.waitForTimeout(150);
    return page.evaluate(() => {
      const viewport = document.querySelector(".conversation-scroll");
      const top = viewport.getBoundingClientRect().top;
      const row = [...viewport.querySelectorAll(".message")].find(
        (node) => node.getBoundingClientRect().bottom > top,
      );
      return { id: row?.id, offset: row?.getBoundingClientRect().top - top };
    });
  };
  const startSampling = async (anchor) =>
    page.evaluate((anchor) => {
      window.__taskSampling = true;
      window.__taskSamples = [];
      const sample = () =>
        setTimeout(() => {
          if (!window.__taskSampling) return;
          const viewport = document.querySelector(".conversation-scroll");
          const row = anchor.id && document.getElementById(anchor.id);
          window.__taskSamples.push({
            top: viewport.scrollTop,
            width: viewport.clientWidth,
            bottom: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight,
            offset: row
              ? row.getBoundingClientRect().top - viewport.getBoundingClientRect().top
              : null,
          });
          requestAnimationFrame(sample);
        }, 0);
      requestAnimationFrame(sample);
    }, anchor);
  const stopSampling = async (label, reading, anchor) => {
    await page.waitForTimeout(150);
    const frames = await page.evaluate(() => {
      window.__taskSampling = false;
      return window.__taskSamples;
    });
    const shift = Math.max(
      ...frames.map((frame) =>
        reading ? Math.abs((frame.offset ?? Infinity) - anchor.offset) : Math.abs(frame.bottom),
      ),
    );
    evidence.scroll.push({ label, reading, anchor, maxShift: shift, frames });
    await writeFile(
      resolve(output, "conversation-task-result.json"),
      JSON.stringify(evidence, null, 2),
    );
    check(`${label}: ${frames.length} frames, max movement ${shift}px`, shift <= 2);
  };
  const sameConversation = async () =>
    page.evaluate(() => {
      const hub = window.__qa.hub.getState(),
        dock = window.__qa.dock.getState();
      return (
        hub.page === "workbench" &&
        hub.activeSession === "qa" &&
        dock.tabs.find((tab) => tab.id === dock.activeId)?.kind === "task"
      );
    });

  let anchor = await capture(false);
  await startSampling(anchor);
  await entry.click();
  await detail.waitFor();
  await detail.getByText("本轮执行已结束，等待你审核", { exact: true }).waitFor();
  await stopSampling("open-task-at-bottom", false, anchor);
  check("opens a task beside the same conversation", await sameConversation());
  check(
    "one conversation and composer are mounted",
    (await page.locator(".conversation:visible").count()) === 1,
  );
  await contentTab("任务").click();
  await detail.getByRole("heading", { name: "任务目标" }).waitFor();
  await page.screenshot({ path: resolve(output, "conversation-task-light.png") });
  const original = await page.evaluate(() => window.__qa.dock.getState().activeId);
  await entry.click();
  check(
    "repeated entry clicks reuse the task tab",
    await page.evaluate(
      (id) =>
        window.__qa.dock.getState().activeId === id &&
        window.__qa.dock.getState().tabs.filter((tab) => tab.kind === "task").length === 1,
      original,
    ),
  );
  await page.evaluate(() => window.__qa.theme.getState().set({ mode: "dark" }));
  await page.screenshot({ path: resolve(output, "conversation-task-dark.png") });
  await page.evaluate(() => window.__qa.theme.getState().set({ mode: "light" }));
  await contentTab("来源记录").click();
  await detail.getByRole("heading", { name: "发现依据" }).waitFor();
  check("source records stay inside the task panel", await sameConversation());
  await contentTab("关联资源").click();
  await detail.getByRole("button", { name: "挂载资源", exact: true }).waitFor();
  check("resource management stays beside the conversation", await sameConversation());
  await contentTab("执行会话").click();
  await detail.getByText("执行会话已在左侧打开", { exact: true }).waitFor();
  check(
    "execution tab keeps a single conversation",
    (await page.locator(".conversation:visible").count()) === 1,
  );
  await contentTab("交付与审核").click();
  await detail.getByRole("button", { name: "通过审核", exact: true }).click();
  await detail.getByText("交付已通过审核", { exact: true }).waitFor();
  check(
    "approval updates both the panel and linked task state",
    (await sameConversation()) &&
      (await page.evaluate(() => window.__qa.inbox.getState().page.items[0].stage === "done")),
  );

  await page.evaluate(async () => {
    const task = window.__qaTaskItems[0];
    task.stage = "review";
    task.revision++;
    await window.__qa.refreshTaskInbox();
  });
  await detail.getByRole("button", { name: "提出修改", exact: true }).click();
  const rework = page.getByRole("dialog", { name: "提出修改", exact: true });
  await rework
    .getByRole("textbox", { name: "修改意见", exact: true })
    .fill("请补充窄面板下的验证结果。");
  await rework.getByRole("button", { name: "提交修改并继续", exact: true }).click();
  await rework.waitFor({ state: "hidden" });
  check(
    "follow-up uses the original task without leaving the conversation",
    (await sameConversation()) &&
      (await page.evaluate(() =>
        window.__calls.some(
          (call) =>
            call.command === "task_inbox_action" &&
            call.args.request.action === "rework" &&
            call.args.request.note === "请补充窄面板下的验证结果。",
        ),
      )),
  );
  await contentTab("任务").click();

  anchor = await capture(true);
  await startSampling(anchor);
  await page.getByRole("button", { name: "收起工具面板", exact: true }).click();
  await entry.click();
  await page.evaluate(() => {
    window.__taskStream = setInterval(() => {
      const hub = window.__qa.hub;
      const session = hub.getState().sessions.find((item) => item.id === "qa");
      const messages = session.messages.map((item, index) =>
        index === session.messages.length - 1
          ? {
              ...item,
              blocks: item.blocks.map((block) => ({
                ...block,
                text: block.text + "\n\n任务仍在持续输出。",
              })),
            }
          : item,
      );
      hub.getState().update({
        sessions: hub
          .getState()
          .sessions.map((item) => (item.id === session.id ? { ...session, messages } : item)),
      });
    }, 25);
  });
  const splitter = page.getByRole("separator", { name: "调整工具面板宽度", exact: true });
  const bounds = await splitter.boundingBox();
  assert.ok(bounds, "tool splitter exists");
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 170, bounds.y + bounds.height / 2, { steps: 16 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  await page.evaluate(() => clearInterval(window.__taskStream));
  await stopSampling("reading-while-reopening-resizing-and-streaming", true, anchor);
  await page.screenshot({ path: resolve(output, "conversation-task-reading.png") });

  await page.evaluate(() => window.__qa.hub.getState().update({ toolWidth: 360 }));
  await page.waitForTimeout(150);
  const overflow = await panel.evaluate((node) => {
    const overflowing = [...node.querySelectorAll("*")].filter((element) => {
      const style = getComputedStyle(element);
      return (
        element.getClientRects().length &&
        element.clientWidth > 0 &&
        element.scrollWidth > element.clientWidth + 2 &&
        !["auto", "scroll", "hidden", "clip"].includes(style.overflowX)
      );
    });
    return {
      width: node.clientWidth,
      scrollWidth: node.scrollWidth,
      overflowing: overflowing.map((element) => element.className),
    };
  });
  evidence.narrowPanel = overflow;
  check(
    "task details fit a narrow tool panel",
    overflow.scrollWidth <= overflow.width + 2 && !overflow.overflowing.length,
  );
  await page.screenshot({ path: resolve(output, "conversation-task-narrow.png") });
  await detail.getByRole("button", { name: "前往任务管理", exact: true }).click();
  await page
    .locator(".task-board-page:not(.task-inbox-panel) .inbox-task-detail")
    .getByRole("heading", { name: "优化会话中的任务跟进体验", exact: true })
    .waitFor();
  check(
    "explicit management entry opens the selected task",
    await page.evaluate(
      () =>
        window.__qa.hub.getState().page === "inbox" &&
        window.__qa.hub.getState().activeSession === "qa",
    ),
  );
  await page
    .getByRole("navigation", { name: "主导航", exact: true })
    .getByRole("button", { name: "会话", exact: true })
    .click();
  await detail.waitFor();
  check(
    "returning to the conversation restores the task tab",
    await page.evaluate((id) => window.__qa.dock.getState().activeId === id, original),
  );
  await detail.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  await panel.waitFor({ state: "hidden" });

  await page.evaluate(() => {
    window.__qaTaskGetError = "验收样本：任务暂时读取失败";
  });
  await entry.click();
  await panel.getByText("无法读取任务详情", { exact: true }).waitFor();
  await page.evaluate(() => {
    window.__qaTaskGetError = "";
  });
  await panel.getByRole("button", { name: "重试", exact: true }).click();
  await detail.waitFor();
  check("failed task loading can retry without leaving the conversation", await sameConversation());
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.evaluate(() => window.__qa.requestSessionTask("qa"));
  await detail.waitFor();
  check("existing follow-up entry uses the same task panel", await sameConversation());

  await page.evaluate(async () => {
    const hub = window.__qa.hub;
    const base = hub.getState().sessions[0];
    const second = {
      ...base,
      id: "qa-two",
      name: "另一会话",
      messages: base.messages.map((message) => ({ ...message, id: message.id + "-two" })),
    };
    hub.getState().update({ sessions: [base, second], activeSession: second.id });
    window.__qaTaskItems.push({
      ...window.__qaTaskItems[0],
      id: "task-two",
      title: "另一个会话的任务",
      sessionId: second.id,
      source: { ...window.__qaTaskItems[0].source, sessionId: second.id },
    });
    await window.__qa.refreshTaskInbox();
  });
  await entry.click();
  await panel.getByRole("heading", { name: "另一个会话的任务", exact: true }).waitFor();
  await page.evaluate(() => window.__qa.hub.getState().update({ activeSession: "qa" }));
  await panel
    .filter({ visible: true })
    .getByRole("heading", { name: "优化会话中的任务跟进体验", exact: true })
    .waitFor();
  check("task details remain isolated when switching conversations", await sameConversation());
  await page.evaluate(async () => {
    window.__qaTaskItems = window.__qaTaskItems.filter((item) => item.sessionId !== "qa");
    await window.__qa.refreshTaskInbox();
  });
  await panel.filter({ visible: true }).getByText("任务已移除", { exact: true }).waitFor();
  check(
    "a removed task does not leave actionable stale details",
    (await page.locator(".task-inbox-panel:visible .inbox-task-detail").count()) === 0,
  );
  await writeFile(
    resolve(output, "conversation-task-result.json"),
    JSON.stringify(evidence, null, 2),
  );
}
