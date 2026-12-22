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
  const conversation = page.locator(".conversation:visible");
  const completion = conversation.getByRole("region", { name: "确认任务完成", exact: true });
  const confirm = completion.getByRole("button", { name: "确认完成", exact: true });
  const supplement = completion.getByRole("button", { name: "补充说明", exact: true });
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
  await completion.waitFor();
  check(
    "task completion appears between the execution result and the composer",
    await completion.evaluate((card) => {
      const result = document.querySelector('[data-message-id="task-demo-message-40"]');
      const composer = card.closest(".composer-wrap").querySelector(".context-bar");
      const bounds = card.getBoundingClientRect();
      const composerBounds = composer.getBoundingClientRect();
      return (
        result.getBoundingClientRect().bottom <= bounds.top &&
        Math.abs(bounds.bottom - composerBounds.top) <= 1 &&
        bounds.left >= composerBounds.left &&
        bounds.right <= composerBounds.right
      );
    }),
  );
  await completion.getByText("任务待确认", { exact: true }).waitFor();
  check(
    "pending confirmation is one compact row beside both task actions",
    (await completion.boundingBox()).height <= 42 &&
      (await supplement.isVisible()) &&
      (await confirm.isVisible()),
  );
  await conversation.locator(".composer-wrap").screenshot({
    path: resolve(output, "conversation-task-compact.png"),
  });
  await page.screenshot({ path: resolve(output, "conversation-task-confirmation.png") });
  await startSampling(anchor);
  await entry.click();
  await detail.waitFor();
  await detail.getByRole("heading", { name: "任务目标" }).waitFor();
  await stopSampling("open-task-at-bottom", false, anchor);
  check("opens a task beside the same conversation", await sameConversation());
  check(
    "task details no longer contain a delivery tab",
    (await contentTab("交付与审核").count()) === 0,
  );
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
  await contentTab("任务记录").click();
  await detail.getByRole("region", { name: "任务时间线" }).waitFor();
  await detail.getByText("发现依据", { exact: true }).click();
  check("source records stay inside the task panel", await sameConversation());
  await contentTab("关联资源").click();
  check("resource management stays beside the conversation", await sameConversation());
  await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    const current = hub.sessions.find((session) => session.id === hub.activeSession);
    const make = (id, name, extra = {}) => ({
      ...current,
      id,
      name,
      messages: [],
      status: "idle",
      ...extra,
    });
    hub.update({
      sessions: [
        ...Array.from({ length: 20 }, (_, index) =>
          make(`resource-schedule-${index}`, "定时同步任务", { scheduleId: "resource-schedule" }),
        ),
        make("resource-dispatched", "用户派发 · 对账核验", { inboxId: "resource-inbox" }),
        make("resource-manual", "手动会话 · 补充资料"),
        make("resource-notes", "手动会话 · 会议纪要"),
        make("resource-draft", "手动会话 · 文档草稿"),
        make("resource-review", "手动会话 · 验收记录"),
        ...hub.sessions,
      ],
    });
  });
  await detail.getByRole("button", { name: "挂载资源", exact: true }).click();
  const source = detail.getByRole("combobox", { name: "资源来源会话", exact: true });
  check("task execution is the default resource source", (await source.innerText()) === "验收会话");
  await source.click();
  const options = page.getByRole("listbox");
  await options.getByRole("option", { name: "用户派发 · 对账核验", exact: true }).waitFor();
  check(
    "resource sources omit scheduled runs and retain dispatched and manual sessions",
    (await options.getByRole("option", { name: "定时同步任务", exact: true }).count()) === 0 &&
      (await options.getByRole("option", { name: "手动会话 · 补充资料", exact: true }).count()) ===
        1,
  );
  const search = options.getByRole("searchbox", { name: "搜索资源来源会话" });
  await search.fill("定时同步任务");
  check(
    "search does not include scheduled runs",
    await options.getByText("没有匹配的选项", { exact: true }).isVisible(),
  );
  await search.fill("补充资料");
  await options.getByRole("option", { name: "手动会话 · 补充资料", exact: true }).click();
  await detail.getByRole("button", { name: "挂载：补充资料需求", exact: true }).waitFor();
  check(
    "selecting a manual session loads only that session's resource",
    (await source.innerText()) === "手动会话 · 补充资料" &&
      (await page.evaluate(() =>
        window.__calls.some(
          ({ command, args }) =>
            command === "session_deliveries" && args.sessionId === "resource-manual",
        ),
      )),
  );
  await contentTab("执行会话").click();
  await detail.getByText("执行会话已在左侧打开", { exact: true }).waitFor();
  check(
    "execution tab keeps a single conversation",
    (await page.locator(".conversation:visible").count()) === 1,
  );
  await supplement.click();
  const note = completion.getByRole("textbox", { name: "补充说明", exact: true });
  const cancel = completion.getByRole("button", { name: "取消", exact: true });
  const submit = completion.getByRole("button", { name: "提交并继续", exact: true });
  check(
    "follow-up opens a focused single-line input",
    await note.evaluate(
      (field) =>
        field instanceof HTMLInputElement && field.type === "text" && field.matches(":focus"),
    ),
  );
  check("follow-up requires a written instruction", await submit.isDisabled());
  await note.press("Enter");
  check("Enter leaves empty feedback unsubmitted", await note.isVisible());
  await cancel.click();
  await page.waitForFunction(() => document.activeElement?.textContent === "补充说明");
  await supplement.click();
  const feedback = "请补充窄面板下的验证结果。";
  await note.fill(feedback);
  const alignedFeedback = (maxWidth) =>
    completion.evaluate((card, maxWidth) => {
      const composer = card.closest(".composer-wrap").querySelector(".context-bar");
      const bounds = card.getBoundingClientRect();
      const input = card.querySelector("input").getBoundingClientRect();
      const buttons = [...card.querySelectorAll("button")].map((button) =>
        button.getBoundingClientRect(),
      );
      return (
        bounds.width <= maxWidth &&
        bounds.height <= 44 &&
        Math.abs(bounds.bottom - composer.getBoundingClientRect().top) <= 1 &&
        input.width > 0 &&
        input.left >= bounds.left &&
        buttons.length === 2 &&
        buttons.every(
          (button) =>
            button.left >= input.right &&
            button.right <= bounds.right &&
            Math.abs(button.top - input.top) <= 1 &&
            Math.abs(button.height - input.height) <= 1,
        )
      );
    }, maxWidth);
  check(
    "single-line feedback aligns with both buttons and touches the composer",
    await alignedFeedback(760),
  );
  await conversation.locator(".composer-wrap").screenshot({
    path: resolve(output, "conversation-task-compact-feedback.png"),
  });
  await page.screenshot({ path: resolve(output, "conversation-task-follow-up.png") });
  await page.setViewportSize({ width: 1120, height: 860 });
  check(
    "feedback and actions remain aligned in a single row in a narrow composer",
    await alignedFeedback(400),
  );
  await conversation.locator(".composer-wrap").screenshot({
    path: resolve(output, "conversation-task-compact-narrow.png"),
  });
  await page.setViewportSize({ width: 1728, height: 980 });
  check("feedback survives resizing the composer", (await note.inputValue()) === feedback);
  await note.press("Enter");
  await completion.waitFor({ state: "hidden" });
  await conversation.getByText(feedback, { exact: true }).waitFor();
  check(
    "Enter submits follow-up to the original task without leaving the conversation",
    (await sameConversation()) &&
      (await page.evaluate((note) => {
        const task = window.__qa.inbox.getState().page.items[0];
        const request = window.__calls.find(
          (call) => call.command === "task_inbox_action" && call.args.request.action === "rework",
        )?.args.request;
        return (
          request?.id === task.id &&
          request.revision === 1 &&
          request.runId === "task-demo-run" &&
          request.note === note &&
          task.stage === "running" &&
          task.sessionId === "qa" &&
          task.runId === "task-demo-rework-run"
        );
      }, feedback)),
  );
  await page.evaluate(async () => {
    const task = window.__qaTaskItems[0];
    const hub = window.__qa.hub;
    const sessions = hub.getState().sessions.map((session) =>
      session.id === task.sessionId
        ? {
            ...session,
            status: "completed",
            messages: session.messages.map((message) =>
              message.runId === task.runId && message.role === "assistant"
                ? {
                    ...message,
                    status: "completed",
                    blocks: [
                      { id: "task-demo-rework-result", type: "text", text: "已补充窄面板验证。" },
                    ],
                  }
                : message,
            ),
          }
        : session,
    );
    Object.assign(task, { stage: "review", executionStatus: "completed", revision: 3 });
    hub.getState().update({ sessions });
    await window.__qa.refreshTaskInbox();
  });
  await confirm.click();
  await conversation.getByText("任务已完成", { exact: true }).waitFor();
  check(
    "confirming the new execution updates the original task and keeps a receipt in the conversation",
    (await sameConversation()) &&
      (await page.evaluate(() => {
        const task = window.__qa.inbox.getState().page.items[0];
        const request = window.__calls.find(
          (call) => call.command === "task_inbox_action" && call.args.request.action === "accept",
        )?.args.request;
        return (
          request?.id === task.id &&
          request.revision === 3 &&
          request.runId === task.runId &&
          task.stage === "done"
        );
      })),
  );
  await page.screenshot({ path: resolve(output, "conversation-task-complete.png") });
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
    const base = hub.getState().sessions.find((session) => session.id === "qa");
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
