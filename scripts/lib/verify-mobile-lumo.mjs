import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { taskInboxStage } from "@lumo/protocol/task-inbox";
import { createMobileTaskStateFixture } from "./verify-mobile-task-states.mjs";
import { verifyMobileLumoAvatar } from "./verify-mobile-icons.mjs";

// Production mobile export, desktop store/dispatcher and encrypted local relay.
// Native persistence/execution are isolated so no personal task or Agent is touched.
export function createMobileLumoFixture({ useHub, useTaskInbox }) {
  const fixture = createMobileTaskStateFixture({ useHub, useTaskInbox });
  fixture.plan = useHub.getState().schedules[0];
  useHub.setState({
    sessions: [],
    schedules: [],
    lumoSettings: { agentId: "codex", permissionMode: "ask" },
  });
  const parent = useHub.getState().newSession("single", "", { kind: "lumo", activate: false });
  const root = parent.id;
  const makeSession = (id, name, kind, status = "completed", inboxId) => ({
    ...parent,
    id,
    name,
    kind: undefined,
    workspaceId: "task-project",
    inboxId,
    status,
    lumoDelegation: {
      parentSessionId: root,
      sourceRunId: id === "lumo-execution" ? "dispatch-turn" : `${id}-dispatch`,
      kind,
      roleId: "reviewer",
      reason: "在 Lumo 项目中实施并核对结果",
    },
    messages: [
      {
        id: `${id}-reply`,
        role: "assistant",
        name: "Codex",
        status,
        time: Date.now(),
        runId: `${id}-run`,
        blocks: [
          {
            id: `${id}-text`,
            type: "text",
            text:
              status === "thinking"
                ? "正在检查移动端入口与执行状态。"
                : "已核对项目归属与会话记录。",
          },
        ],
      },
    ],
  });
  fixture.parentId = root;
  fixture.childId = "lumo-execution";
  fixture.approvals = [];
  fixture.conversationReads = [];
  fixture.taskReads = [];
  const appearance = process.argv.includes("--preview") ? undefined : Promise.withResolvers();
  fixture.releaseAppearance = () => appearance?.resolve();
  fixture.beforeRequest = async (request) => {
    if (request.method === "lumo_appearance_get") await appearance?.promise;
    if (request.method === "lumo_open" || request.method === "view_session") {
      fixture.conversationReads.push(request);
      if (request.method === "lumo_open") await fixture.holdOpen;
      if (request.args?.sessionId === root) await fixture.holdParentView;
    }
    if (request.method === "task_inbox_get") {
      fixture.taskReads.push(request.args.id);
      if (request.args.id === "lumo-review") await fixture.holdTaskDetail;
    }
  };
  const running = {
    ...structuredClone(fixture.items.find((i) => i.id === "waiting")),
    id: "lumo-running",
    title: "修复 Lumo 移动端管家入口",
    sessionId: fixture.childId,
    executionWaiting: undefined,
    source: {
      kind: "agent",
      id: `lumo:${root}`,
      name: "Lumo 管家",
      sessionId: root,
      evidence: "手机管家验收",
      eventId: "lumo-running",
    },
  };
  const queued = {
    ...structuredClone(fixture.items.find((i) => i.id === "default-task")),
    id: "lumo-queued",
    title: "补充手机布局验证",
    sessionId: undefined,
    source: { ...running.source, eventId: "lumo-queued" },
  };
  const review = {
    ...structuredClone(fixture.items.find((i) => i.id === "review")),
    id: "lumo-review",
    title: "验收管家任务归属",
    sessionId: "lumo-review-session",
    source: { ...running.source, eventId: "lumo-review" },
  };
  fixture.items.splice(0, fixture.items.length, running, queued, review);
  const publish = (pending = 1) =>
    useTaskInbox.setState({
      page: {
        items: structuredClone(fixture.items),
        total: fixture.items.length,
        counts: { pending, started: 2, dismissed: 0 },
      },
    });
  fixture.publish = publish;
  useHub.setState({
    sessions: [
      parent,
      makeSession(fixture.childId, running.title, "task", "thinking", running.id),
      makeSession(review.sessionId, review.title, "task", "completed", review.id),
      makeSession("lumo-query", "核对当前项目配置", "session"),
    ],
    approve: async (message, allow) => {
      fixture.approvals.push({ id: message.id, allow });
      useHub.setState({
        sessions: useHub.getState().sessions.map((s) =>
          s.id !== fixture.childId
            ? s
            : {
                ...s,
                status: "thinking",
                messages: s.messages.map((m) =>
                  m.id !== message.id ? m : { ...m, status: "thinking", approval: undefined },
                ),
              },
        ),
      });
      running.executionWaiting = undefined;
      publish();
    },
  });
  const native = fixture.native;
  fixture.native = async (command, args) => {
    if (command === "task_inbox_get" && args.id === "missing-task")
      throw Error("任务不存在，请刷新收件箱");
    if (command === "task_inbox_get" && args.id === "empty-task")
      return { handled: true, value: null };
    if (command === "lumo_work_list")
      return {
        handled: true,
        value: {
          items: [
            ...fixture.items.map((i) => ({
              id: i.id,
              kind: "task",
              title: i.title,
              sessionId: i.sessionId,
              workspaceIds: [i.workspaceId],
              stage: taskInboxStage(i),
              waiting: i.executionWaiting,
              status: i.executionWaiting ? "approval" : i.executionStatus || "queued",
              agentId: i.agentId,
              roleId: "reviewer",
            })),
            {
              id: "lumo-query",
              kind: "session",
              sessionId: "lumo-query",
              title: "核对当前项目配置",
              agentId: "codex",
              status: "completed",
            },
          ],
        },
      };
    const result = await native(command, args);
    if (command === "task_inbox_action" && args.request?.action === "stop") {
      useHub.setState({
        sessions: useHub.getState().sessions.map((s) =>
          s.id === fixture.childId
            ? {
                ...s,
                status: "cancelled",
                messages: s.messages.map((m) => ({
                  ...m,
                  status: "cancelled",
                  approval: undefined,
                })),
              }
            : s,
        ),
      });
    }
    return result;
  };
  fixture.waitForApproval = () => {
    running.executionWaiting = "permission";
    useHub.setState({
      sessions: useHub.getState().sessions.map((s) =>
        s.id !== fixture.childId
          ? s
          : {
              ...s,
              status: "approval",
              messages: s.messages.map((m) => ({
                ...m,
                status: "approval",
                approval: {
                  id: "mobile-lumo-approval",
                  title: "允许运行项目验证",
                  description: "在隔离项目中运行移动端检查",
                  command: "pnpm check",
                },
              })),
            },
      ),
    });
    publish();
  };
  const updateParent = (update) =>
    useHub.setState({
      sessions: useHub
        .getState()
        .sessions.map((session) => (session.id !== root ? session : update(session))),
    });
  fixture.summaryId = "mobile-lumo-summary";
  fixture.startReply = () =>
    updateParent((session) => {
      const request = session.messages.at(-1);
      const row = (id, role, text, offset, fields = {}) => ({
        id,
        role,
        name: role === "user" ? "你" : "Lumo",
        status: "completed",
        time: request.time + offset,
        blocks: [{ id: id + "-text", type: "text", text }],
        ...fields,
      });
      return {
        ...session,
        status: "thinking",
        messages: [
          ...session.messages,
          row("private-segment", "assistant", "正在核对项目的内部安排。", 10, {
            runId: "dispatch-turn",
            segmentClosed: true,
            blocks: [
              {
                id: "opening",
                type: "text",
                phase: "commentary",
                text: "正在核对项目的内部安排。",
              },
            ],
          }),
          row(fixture.summaryId, "assistant", "", 20, {
            runId: "dispatch-turn",
            status: "thinking",
            lumoReplyTo: request.id,
            blocks: [
              { id: "planning", type: "thought", text: "手机验收顺序的思考摘要。" },
              {
                id: "test",
                type: "tool",
                text: JSON.stringify({
                  type: "commandExecution",
                  command: "pnpm check",
                  status: "completed",
                  aggregatedOutput: "Verified",
                }),
              },
            ],
          }),
          row("mobile-lumo-progress", "assistant", "修复已就绪，审阅成员正在复核待处理徽标。", 30, {
            lumoProgress: true,
            lumoReplyTo: request.id,
            lumoWorkIds: [running.id],
          }),
          row("unrelated-topic", "user", "请另行核对项目发布记录。", 40),
          row("unrelated-reply", "assistant", "发布记录稍后独立汇报。", 50, {
            lumoReplyTo: "unrelated-topic",
          }),
        ],
      };
    });
  fixture.streamReply = (text, completed = false) =>
    updateParent((session) => {
      const status = completed ? "completed" : "thinking";
      return {
        ...session,
        status,
        messages: session.messages.map((message) =>
          message.id !== fixture.summaryId
            ? message
            : {
                ...message,
                status,
                blocks: [
                  ...message.blocks.filter((block) => block.id !== "streaming-answer"),
                  { id: "streaming-answer", type: "text", phase: "final_answer", text },
                ],
              },
        ),
      };
    });
  fixture.addStoppedSummary = () =>
    updateParent((session) => ({
      ...session,
      status: "cancelled",
      messages: [
        ...session.messages,
        {
          id: "lumo-progress-qa-delivery",
          role: "assistant",
          name: "Lumo",
          status: "completed",
          time: Date.now(),
          lumoProgress: true,
          lumoReplyTo: session.messages[0].id,
          lumoWorkIds: [running.id],
          blocks: [
            {
              id: "qa-delivery-text",
              type: "text",
              text: `「${running.title}」已经完成。 [查看结果](lumo://open/task/${running.id})`,
            },
          ],
        },
        {
          id: "lumo-result-qa-stopped-summary",
          role: "user",
          name: "Lumo 任务回执",
          time: Date.now(),
          blocks: [{ id: "qa-result", type: "text", text: "子任务完成。" }],
        },
        {
          id: "lumo-answer-qa-stopped-summary",
          runId: "lumo-resume-qa-stopped-summary",
          role: "assistant",
          name: "Lumo",
          status: "cancelled",
          time: Date.now(),
          lumoReplyTo: session.messages[0].id,
          lumoWorkIds: [running.id],
          blocks: [],
        },
      ],
    }));
  fixture.addScheduleConversation = () => {
    const session = makeSession("lumo-schedule-chat", "定时巡检的执行会话", "session");
    useHub.setState({
      schedules: [fixture.plan],
      sessions: [
        ...useHub.getState().sessions,
        {
          ...session,
          lumoDelegation: undefined,
          scheduleId: fixture.plan.id,
          messages: session.messages.map((message) => ({
            ...message,
            blocks: [{ id: "lumo-schedule-body", type: "text", text: "本轮巡检已核对发布记录。" }],
          })),
        },
      ],
    });
  };
  publish();
  return fixture;
}

async function verifyWorkSheetDrag(page, engine) {
  const handle = page.getByTestId("mobile-lumo-sheet-handle");
  const heading = page.getByRole("heading", { name: "已安排的工作", exact: true });
  const workButton = page.getByRole("button", { name: "已安排的工作", exact: true });
  const firstCard = page.getByRole("button", {
    name: "查看执行：修复 Lumo 移动端管家入口",
    exact: true,
  });
  const cdp = engine === "chromium" ? await page.context().newCDPSession(page) : undefined;
  const touch = async (target, type, x, y) => {
    const finished = type === "touchEnd" || type === "touchCancel";
    if (cdp) {
      await cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: finished ? [] : [{ x, y }],
      });
      return;
    }
    await target.evaluate(
      (node, { type, finished, x, y }) => {
        const touch = document.createTouch
          ? document.createTouch(window, node, 1, x, y, x, y, x, y)
          : new Touch({ identifier: 1, target: node, clientX: x, clientY: y });
        const touchList = (...items) =>
          document.createTouchList ? document.createTouchList(...items) : items;
        const changedTouches = touchList(touch);
        const touches = finished ? touchList() : changedTouches;
        node.dispatchEvent(
          new TouchEvent(type.toLowerCase(), {
            touches,
            targetTouches: touches,
            changedTouches,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { type, finished, x, y },
    );
  };
  const drag = async (target, { x, y }, offsets, { inspect, cancel } = {}) => {
    await touch(target, "touchStart", x, y);
    for (const offset of offsets) {
      await page.waitForTimeout(40);
      await touch(target, "touchMove", x, y + offset);
    }
    await inspect?.();
    await touch(target, cancel ? "touchCancel" : "touchEnd", x, y + offsets.at(-1));
  };
  const center = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const viewport = page.viewportSize();
  try {
    await handle.waitFor();
    const initial = await handle.boundingBox();
    const waitForHandleAtRest = () =>
      page.waitForFunction(
        (y) =>
          Math.abs(
            document
              .querySelector('[data-testid="mobile-lumo-sheet-handle"]')
              ?.getBoundingClientRect().top - y,
          ) < 2,
        initial.y,
      );
    await drag(handle, center(initial), [9, 16, 24, 30], {
      inspect: async () => {
        assert((await handle.boundingBox()).y >= initial.y + 10, "拖拽时面板应随手势下移");
      },
    });
    await waitForHandleAtRest();
    await drag(handle, center(initial), [15, 45, 75, 110, 150], { cancel: true });
    await waitForHandleAtRest();
    await drag(handle, center(initial), [15, 45, 75, 110, 150]);
    await heading.waitFor({ state: "hidden" });
    await workButton.click();
    await waitForHandleAtRest();

    await page.setViewportSize({ width: viewport.width, height: 460 });
    const scroll = await firstCard.evaluateHandle((node) => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (
          getComputedStyle(parent).overflowY === "auto" &&
          parent.scrollHeight > parent.clientHeight
        )
          return parent;
      }
      return null;
    });
    const scrollElement = scroll.asElement();
    assert(scrollElement, "短视口里的工作列表应可以滚动");
    const list = await scrollElement.boundingBox();
    const start = { x: list.x + list.width / 2, y: list.y + list.height * 0.45 };
    if (cdp) {
      await drag(firstCard, start, [-15, -35, -60, -90]);
    } else {
      await scrollElement.evaluate((node) => node.scrollBy(0, 100));
    }
    await page.waitForFunction((node) => node.scrollTop > 20, scrollElement);
    const scrollViewTop = (await handle.boundingBox()).y;
    await drag(firstCard, start, [15, 45, 75, 110, 150], {
      inspect: async () => {
        assert(
          Math.abs((await handle.boundingBox()).y - scrollViewTop) < 2,
          "列表区域下滑应保持面板位置",
        );
      },
    });
    await heading.waitFor();
    await scroll.dispose();
  } finally {
    await page.setViewportSize(viewport);
    await cdp?.detach();
  }
}

export async function verifyMobileLumo({
  page,
  fixture,
  useHub,
  output,
  errors,
  alerts,
  engine,
  browserVersion,
}) {
  const evidence = {
    passed: false,
    engine,
    browserVersion,
    checks: [],
    screenshots: [],
    limitations: [
      "生产移动 Web、真实桌面远程分发和加密本地中继；原生持久化与执行回执使用隔离适配器，未调用真实模型或实体手机。",
    ],
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tab = () => page.getByRole("tab", { name: /^Lumo 管家/ });
  const badge = () => tab().getByTestId("lumo-activity-badge");
  const assertWorkEntryAlignment = async (name, label) => {
    const header = page.getByTestId("mobile-page-header");
    const [heading, leading, text, icon] = await Promise.all([
      header.getByRole("heading").boundingBox(),
      header.getByRole("button", { name: "切换会话", exact: true }).boundingBox(),
      button(name).getByText(label).boundingBox(),
      button(name).locator(":scope > :first-child").boundingBox(),
    ]);
    assert(heading && leading && text && icon);
    assert(Math.abs(heading.x - text.x) <= 1, "工作入口文字与页面标题左对齐");
    assert(Math.abs(leading.x + leading.width / 2 - icon.x - icon.width / 2) <= 1);
  };
  const showActivity = async (label) => {
    await page.getByRole("tab", { name: `Lumo 管家，${label}`, exact: true }).waitFor();
    await badge().waitFor();
    assert.equal((await tab().innerText()).trim(), "管家");
  };
  const pass = (name) => {
    evidence.checks.push(name);
    console.log("PASS", name);
  };
  const capture = async (name) => {
    const file = `mobile-lumo-${name}.png`;
    await page.screenshot({ path: join(output, file) });
    evidence.screenshots.push(file);
  };
  const close = () => button("关闭管家面板").last().click();
  const waitForRead = async (condition) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      const read = fixture.conversationReads.find(condition);
      if (read) return read;
      await page.waitForTimeout(25);
    }
    throw Error("未收到预期的管家会话请求");
  };
  const loader = page.getByTestId("mobile-lumo-initial-loading");
  const assertLoaderCentered = () =>
    loader.evaluate((indicator) => {
      const center = indicator.getBoundingClientRect();
      const viewport = indicator.parentElement.parentElement.getBoundingClientRect();
      return (
        Math.abs(center.top + center.height / 2 - (viewport.top + viewport.height / 2)) <= 1 &&
        Math.abs(center.left + center.width / 2 - (viewport.left + viewport.width / 2)) <= 1
      );
    });
  try {
    const loadingView = Promise.withResolvers();
    fixture.holdParentView = loadingView.promise;
    try {
      const initialImage = await tab()
        .getByTestId("mobile-lumo-tab-avatar")
        .locator("img")
        .elementHandle();
      const { x, y, width, height } = await tab().boundingBox();
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      fixture.releaseAppearance();
      // The host's image replaces the fallback between press and release.
      await page.waitForFunction((image) => !image.isConnected, initialImage);
    } finally {
      fixture.releaseAppearance();
      await page.mouse.up();
    }
    await page.getByRole("heading", { name: "Lumo 管家", exact: true }).waitFor();
    await button("已安排的工作").waitFor();
    try {
      await loader.waitFor();
      assert(await assertLoaderCentered(), "首次加载图标应在会话区域居中");
      assert.equal(await page.getByText(/正在打开管家|正在同步会话|请更新电脑端/).count(), 0);
      await capture("initial-loading");
    } finally {
      loadingView.resolve();
      fixture.holdParentView = undefined;
    }
    await showActivity("待你处理");
    await verifyMobileLumoAvatar(page);
    await verifyMobileLumoAvatar(page, "mobile-lumo-empty-avatar");
    const welcomePrompt = page.getByText("说说你想完成什么。", { exact: true });
    await welcomePrompt.waitFor();
    await loader.waitFor({ state: "hidden" });
    assert.deepEqual(
      fixture.conversationReads.map((request) => request.method),
      ["view_session"],
    );
    pass("按下时替换形象仍能打开管家；加载图标居中，已有管家只需一次读取");
    const pendingBadge = page.getByTestId("task-pending-badge");
    await pendingBadge.waitFor();
    assert.equal(await pendingBadge.textContent(), "1");
    const badgeStyles = (locator) =>
      locator.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        const parent = node.parentElement.getBoundingClientRect();
        return {
          background: getComputedStyle(node).backgroundColor,
          right: parent.right - bounds.right + bounds.width / 2,
          top: bounds.top - parent.top + bounds.height / 2,
        };
      });
    const verifyPendingBadges = async () => {
      const [assistant, tasks] = await Promise.all([
        badgeStyles(badge()),
        badgeStyles(pendingBadge),
      ]);
      assert.equal(assistant.background, "rgb(199, 53, 61)");
      assert.deepEqual(tasks, assistant);
      assert.equal(
        await pendingBadge.locator(":scope > *").evaluate((node) => getComputedStyle(node).color),
        "rgb(255, 255, 255)",
      );
    };
    await verifyPendingBadges();
    assert.equal(
      await page.getByTestId("mobile-lumo-work-avatar").count(),
      0,
      "空会话不显示左上角管家形象",
    );
    await capture("badge");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('[data-testid="mobile-bottom-navigation"]'))
          .backgroundColor === "rgb(36, 36, 36)",
    );
    await verifyPendingBadges();
    await capture("badge-dark");
    await page.emulateMedia({ colorScheme: "light" });
    pass("管家待处理圆点与任务待处理数字在亮暗主题中使用相同的红色和右上角位置");
    fixture.publish(100);
    await pendingBadge.getByText("99+", { exact: true }).waitFor();
    assert.equal(await pendingBadge.getAttribute("aria-label"), "100 项待处理任务");
    assert.equal((await badgeStyles(pendingBadge)).background, "rgb(199, 53, 61)");
    await capture("badge-overflow");
    fixture.publish(0);
    await pendingBadge.waitFor({ state: "detached" });
    fixture.publish();
    await pendingBadge.getByText("1", { exact: true }).waitFor();
    pass("待处理数量达到 100 时显示 99+ 并保留完整读屏标签，归零后隐藏角标");
    const welcomeViewport = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 568 });
    await assertWorkEntryAlignment("已安排的工作", /^已安排 \d+ 项工作$/);
    assert(
      await welcomePrompt.evaluate(
        (node) => node.offsetHeight <= Number.parseFloat(getComputedStyle(node).lineHeight) + 1,
      ),
      "窄屏的管家欢迎提示保持在一行",
    );
    await page.setViewportSize(welcomeViewport);
    const review = fixture.items.find((item) => item.id === "lumo-review");
    assert.equal(review.stage, "review");
    review.stage = "done";
    fixture.publish();
    const request = "修好 Lumo 移动端的管家入口，检查窄屏显示，完成后告诉我验收结果。";
    await page.getByRole("textbox", { name: "任务消息", exact: true }).fill(request);
    await button("发送消息").click();
    await page
      .getByTestId("conversation-message-history")
      .getByText(request, { exact: true })
      .waitFor();
    await page.getByTestId("mobile-lumo-empty-avatar").waitFor({ state: "hidden" });
    pass("管家空会话欢迎形象加载，320 px 提示单行，发送首条消息后收起");
    assert.equal(globalThis.__mobileSmoke.sent.sessionId, fixture.parentId);
    assert.equal(useHub.getState().sessions.filter((s) => s.kind === "lumo").length, 1);
    await showActivity("执行中");
    await assertWorkEntryAlignment("已安排的工作", /^已安排 \d+ 项工作$/);
    assert.equal((await badgeStyles(badge())).background, "rgb(85, 85, 85)");
    pass("底部管家固定单行文案，右上角徽标区分待处理与执行状态");
    const avatar = page.getByTestId("mobile-lumo-tab-avatar");
    const transform = () =>
      avatar.evaluate((node) => getComputedStyle(node.firstElementChild).transform);
    const frames = new Set();
    for (let i = 0; i < 5; i++) {
      frames.add(await transform());
      await page.waitForTimeout(180);
    }
    assert(frames.size > 1, "working mascot stayed static");
    pass("执行中的手机 Lumo 形象有实际动作，状态来自管家和子工作");
    pass("手机发送复用同一管家会话；管家本轮结束后，子执行仍保持执行中提示");
    const history = page.getByTestId("conversation-message-history");
    const reply = history.locator(`[id="conversation-message-${fixture.summaryId}"]`);
    const sheet = page.getByTestId("mobile-lumo-message-panel");
    fixture.startReply();
    await reply.getByText("正在处理…", { exact: true }).waitFor();
    assert.equal(await history.getByText("正在核对项目的内部安排。", { exact: true }).count(), 0);
    const workCard = reply.getByTestId("mobile-lumo-message-work");
    await workCard.waitFor();
    assert.equal(await history.getByTestId("mobile-lumo-message-work").count(), 1);
    await reply.scrollIntoViewIfNeeded();
    await capture("loading");
    const first = "移动端管家入口已修好，可以从底部「管家」进入。";
    fixture.streamReply(first);
    await reply.getByText(first, { exact: true }).waitFor();
    await capture("streaming");
    await reply.getByRole("button", { name: /查看相关对话/ }).click();
    await sheet.getByRole("heading", { name: "相关对话" }).waitFor();
    await sheet.getByText(first, { exact: true }).waitFor();
    await sheet.getByText("修复已就绪，审阅成员正在复核待处理徽标。", { exact: true }).waitFor();
    assert.equal(await sheet.getByText("发布记录稍后独立汇报。", { exact: true }).count(), 0);
    const cardBackground = (card) =>
      card.evaluate((node) => getComputedStyle(node).backgroundColor);
    const relatedWork = sheet.getByTestId("mobile-lumo-message-work");
    assert.equal(await relatedWork.count(), 1);
    assert.equal(await cardBackground(workCard), await cardBackground(relatedWork));
    const tabResult = "待处理通过右上角圆点提示，底栏保持单行。";
    const narrowResult = "320 px 下可查看回复和子任务详情。";
    const followUp = "打开试用版完成一项待处理工作，确认圆点随状态更新。";
    const final = `${first}\n\n### 已完成\n\n- ${tabResult}\n- ${narrowResult}\n\n### 待验收\n\n- ${followUp}`;
    fixture.streamReply(final + "\n<lumo-rel");
    await sheet.getByText(narrowResult, { exact: true }).waitFor();
    assert(!(await sheet.innerText()).includes("<lumo-rel"));
    await page.setViewportSize({ width: 320, height: 852 });
    assert(await sheet.evaluate((node) => node.scrollWidth <= node.clientWidth));
    await page.setViewportSize({ width: 393, height: 852 });
    assert.equal(
      useHub.getState().sessions.find((session) => session.id === fixture.parentId).status,
      "thinking",
    );
    await capture("related");
    await sheet.getByRole("button", { name: "查看执行详情", exact: true }).click();
    await sheet.getByRole("heading", { name: "执行详情" }).waitFor();
    await sheet.getByText("正在核对项目的内部安排。", { exact: true }).waitFor();
    await sheet.getByRole("button", { name: "执行过程，共 2 项", exact: true }).click();
    await sheet.getByRole("button", { name: /^运行命令.*pnpm check/ }).waitFor();
    await capture("execution-details");
    await sheet.getByRole("button", { name: "返回相关对话", exact: true }).click();
    fixture.streamReply(final, true);
    await sheet.getByText(followUp, { exact: true }).waitFor();
    await sheet
      .getByTestId("mobile-lumo-reply")
      .filter({ hasText: first })
      .getByRole("button", { name: "回复管家", exact: true })
      .click();
    await button("移除管家回复引用").waitFor();
    const preview = `${first} 已完成 ${tabResult} ${narrowResult} 待验收 ${followUp}`;
    await button("移除管家回复引用").getByText(preview, { exact: true }).waitFor();
    await page.getByRole("textbox", { name: "任务消息", exact: true }).fill("请继续核对这条结果");
    await button("发送消息").click();
    await history.getByText("请继续核对这条结果", { exact: true }).waitFor();
    assert.equal(globalThis.__mobileSmoke.sent.textReferences[0].messageId, fixture.summaryId);
    assert.equal(globalThis.__mobileSmoke.sent.textReferences[0].text, final);
    await button("移除管家回复引用").waitFor({ state: "hidden" });
    await history.getByLabel(`引用：${preview}`, { exact: true }).waitFor();
    await reply.scrollIntoViewIfNeeded();
    const actions = await reply
      .getByRole("button", { name: /^(查看执行详情|回复管家|复制回复)$/ })
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
    assert.deepEqual(actions, ["查看执行详情", "回复管家", "复制回复"]);
    await capture("conversation");
    pass("管家气泡在执行结束前流式更新，分开显示执行过程，相关对话实时同步，回复携带原消息引用");
    // Switching bottom tabs leaves the desktop subscribed to the same conversation.
    const readsBefore = fixture.conversationReads.length;
    for (const next of ["任务", "设备"]) {
      await page.getByRole("tab", { name: next, exact: true }).click();
      await tab().click();
      await reply.getByText(first, { exact: true }).waitFor();
      assert.equal(await loader.count(), 0);
    }
    await tab().click();
    await page.waitForTimeout(100);
    assert.equal(fixture.conversationReads.length, readsBefore);
    pass("在底部标签间往返时立即显示已缓存的消息，反复进入不发会话读取请求");
    await button("已安排的工作").click();
    await button("查看执行：修复 Lumo 移动端管家入口").waitFor();
    await button("管理任务：补充手机布局验证").waitFor();
    await page.getByText("验收项目", { exact: false }).filter({ visible: true }).first().waitFor();
    assert.equal(await button("查看执行：修复 Lumo 移动端管家入口").count(), 1);
    await capture("work");
    pass("工作面板合并持久回执与项目会话，去重并包含尚未创建执行会话的排队任务");
    for (const width of [320, 393, 768]) {
      await page.setViewportSize({ width, height: 852 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const [workTitle, workTabs] = await Promise.all([
        page.getByRole("heading", { name: "已安排的工作", exact: true }).boundingBox(),
        page.getByRole("tablist", { name: "工作状态", exact: true }).boundingBox(),
      ]);
      assert(workTitle && workTabs && Math.abs(workTitle.x - workTabs.x) < 1);
      if (width === 320) await capture("work-320");
    }
    await page.setViewportSize({ width: 393, height: 852 });
    await verifyWorkSheetDrag(page, engine);
    pass("顶部拖拽条随手势移动，短拖或取消时回弹，下拉关闭，再次打开后列表可滚动");
    await close();
    await workCard.click();
    await page.getByText("正在检查移动端入口与执行状态。", { exact: true }).waitFor();
    await button("返回 Lumo 管家").waitFor();
    await assertWorkEntryAlignment("返回 Lumo 管家", "由 Lumo 管家安排");
    await showActivity("执行中");
    await capture("execution");
    pass("从管家进入真实项目执行会话，离开管家后仍显示执行状态，提供返回管家入口");
    const readsBeforeBack = fixture.conversationReads.length;
    const returnView = Promise.withResolvers();
    fixture.holdParentView = returnView.promise;
    await page.goBack();
    await button("已安排的工作").waitFor();
    try {
      await reply.getByText(first, { exact: true }).waitFor();
      assert.equal(await loader.count(), 0);
      const read = await waitForRead(
        (request, index) =>
          index >= readsBeforeBack && request.args?.sessionId === fixture.parentId,
      );
      assert(read.args.version, "从其他会话返回应使用缓存版本校验");
    } finally {
      returnView.resolve();
      fixture.holdParentView = undefined;
    }
    await page.reload();
    await button("已安排的工作").waitFor();
    await reply.getByText(first, { exact: true }).waitFor();
    assert(!fixture.conversationReads.some((request) => request.method === "lumo_open"));
    assert.equal(useHub.getState().sessions.filter((s) => s.kind === "lumo").length, 1);
    pass("浏览器返回与刷新恢复管家路由，不重复创建会话");
    fixture.waitForApproval();
    await showActivity("待你处理");
    await button("已安排的工作").click();
    await button("查看执行：修复 Lumo 移动端管家入口").click();
    await page.getByText("允许运行项目验证", { exact: true }).first().waitFor();
    await capture("approval");
    await button("允许").last().click();
    await showActivity("执行中");
    assert.deepEqual(fixture.approvals, [{ id: "lumo-execution-reply", allow: true }]);
    pass("子会话授权等待显示待你处理；手机授权通过原桌面审批链路提交一次");
    await button("返回 Lumo 管家").click();
    await button("管家设置").click();
    await button("管家 Agent").waitFor();
    await button("管家模型").click();
    await button("QA Model").click();
    await button("管家思考深度").click();
    await button("思考深度：高").click();
    const confirmDispatch = page.getByRole("switch", { name: "每次派发前确认", exact: true });
    const allRoles = page.getByRole("switch", { name: "使用全部可用角色", exact: true });
    for (const control of [confirmDispatch, allRoles]) {
      await control.waitFor();
      const { face, target } = await control.evaluate((element) => ({
        face: element.firstElementChild.getBoundingClientRect().toJSON(),
        target: element.getBoundingClientRect().toJSON(),
      }));
      assert.deepEqual([face.width, face.height], [33, 22]);
      assert.deepEqual([target.width, target.height], [44, 44]);
      assert.equal(face.right, target.right);
    }
    await confirmDispatch.press("Space");
    await page
      .getByRole("textbox", { name: "管家工作偏好", exact: true })
      .fill("完成后说明手机验收结果");
    await allRoles.tap({ position: { x: 3, y: 22 } });
    await page.getByRole("checkbox", { name: "写作成员", exact: true }).click();
    const save = button("保存管家设置");
    await save.scrollIntoViewIfNeeded();
    await capture("settings");
    await save.click();
    await page.getByText("已保存，下次执行生效", { exact: true }).waitFor();
    assert.deepEqual(useHub.getState().lumoSettings.roleIds, ["reviewer"]);
    assert.equal(useHub.getState().lumoSettings.nativeModel, "qa-model");
    assert.equal(useHub.getState().lumoSettings.reasoningEffort, "high");
    assert.equal(useHub.getState().lumoSettings.confirmDispatch, true);
    await close();
    await button("管家设置").click();
    await page.getByRole("textbox", { name: "管家工作偏好", exact: true }).waitFor();
    assert.equal(
      await page.getByRole("textbox", { name: "管家工作偏好", exact: true }).inputValue(),
      "完成后说明手机验收结果",
    );
    await close();
    pass("手机保存 Agent 模型、思考深度、派发确认、工作偏好和角色范围，电脑状态同步且再次打开保持");
    review.stage = "review";
    fixture.publish();
    await button("已安排的工作").click();
    await button("管理任务：验收管家任务归属").click();
    await page.getByText("验收管家任务归属", { exact: true }).waitFor();
    await button("管理任务").click();
    await button("验收完成").click();
    assert.equal(fixture.items.find((i) => i.id === "lumo-review").stage, "done");
    await tab().click();
    await button("已安排的工作").click();
    await button("管理任务：修复 Lumo 移动端管家入口").click();
    await button("管理任务").click();
    await button("停止执行").click();
    await capture("stop-confirmation");
    await button("确认停止").click();
    await page.getByText("已请求停止，等待执行电脑确认", { exact: true }).waitFor();
    assert.equal(fixture.actions.filter((a) => a.action === "stop").length, 1);
    pass("从管家直达任务详情，在手机完成验收与停止确认，操作复用任务中心并携带任务修订号");
    await tab().click();
    await button("已安排的工作").waitFor();
    await page.evaluate(() => {
      window.__qaMuteNetwork = true;
      for (const socket of window.__qaSockets)
        if (socket.readyState === WebSocket.OPEN) socket.close(4000, "QA offline");
    });
    await page.getByTestId("mobile-session-connection-state").waitFor();
    await button("已安排的工作").click();
    await page.getByText("电脑未连接，当前为上次同步的进度。", { exact: true }).waitFor();
    assert(await button("管理任务：修复 Lumo 移动端管家入口").isDisabled());
    await capture("offline");
    await close();
    await page.evaluate(() => {
      window.__qaMuteNetwork = false;
      for (const socket of window.__qaSockets)
        if (socket.readyState < WebSocket.CLOSING) socket.close(4000, "QA online");
      window.dispatchEvent(new Event("online"));
    });
    await page.getByTestId("mobile-session-connection-state").waitFor({ state: "hidden" });
    pass("断线保留管家和工作缓存，禁用远程管理；重连后恢复同步");
    for (const item of fixture.items) {
      item.executionStatus = "completed";
      item.executionWaiting = undefined;
      item.stage = "done";
      item.state = "started";
    }
    fixture.publish();
    useHub.setState({
      sessions: useHub.getState().sessions.map((s) => ({
        ...s,
        status: "completed",
        queuedMessages: [],
        messages: s.messages.map((m) => ({ ...m, status: "completed", approval: undefined })),
      })),
    });
    await page.getByRole("tab", { name: "Lumo 管家", exact: true }).waitFor();
    await badge().waitFor({ state: "hidden" });
    await page.waitForTimeout(2900);
    const settled = await transform();
    await page.waitForTimeout(300);
    assert.equal(await transform(), settled, "completion motion did not settle");
    await reply.scrollIntoViewIfNeeded();
    await capture("completed");
    pass("全部工作结束后清除执行状态提示");
    fixture.addStoppedSummary();
    const stoppedSummary = page.getByText("结果汇总已停止。", { exact: true });
    await stoppedSummary.waitFor();
    const stoppedCard = history.getByTestId("mobile-lumo-reply").filter({ has: stoppedSummary });
    await stoppedCard.getByRole("button", { name: "查看执行详情", exact: true }).waitFor();
    await workCard.getByText("已完成", { exact: true }).waitFor();
    assert.equal(await history.getByTestId("mobile-lumo-message-work").count(), 1);
    await stoppedCard.scrollIntoViewIfNeeded();
    await capture("stopped-summary");
    assert.equal(await history.getByRole("link", { name: "查看结果", exact: true }).count(), 0);
    await workCard.tap();
    await page
      .getByText("修复 Lumo 移动端管家入口", { exact: true })
      .filter({ visible: true })
      .waitFor();
    await button("管理任务").waitFor();
    await tab().click();
    await stoppedSummary.waitFor();
    pass("历史交付通知不会重复占用会话；原派发卡片仍可打开任务详情");
    await page.emulateMedia({ reducedMotion: "reduce" });
    fixture.items[0].executionStatus = "running";
    fixture.items[0].stage = "running";
    fixture.publish();
    useHub.setState({
      sessions: useHub
        .getState()
        .sessions.map((s) => (s.id === fixture.childId ? { ...s, status: "thinking" } : s)),
    });
    await showActivity("执行中");
    await page.waitForTimeout(400);
    const still = await transform();
    await page.waitForTimeout(400);
    assert.equal(await transform(), still, "reduced motion did not stop mascot animation");
    pass("减少动态效果设置会停止形象动作，状态徽标仍正常显示");
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) =>
        session.id !== fixture.parentId
          ? session
          : {
              ...session,
              messages: [
                ...session.messages,
                {
                  id: "plugin-build-complete",
                  role: "user",
                  name: "构建插件",
                  time: Date.now(),
                  blocks: [{ id: "plugin-body", type: "text", text: "已生成预览文件。" }],
                  pluginPush: {
                    pluginId: "qa.build",
                    pluginName: "构建插件",
                    mode: "wake",
                    title: "构建完成",
                    sourceRef: { label: "构建记录" },
                    idempotencyKey: "qa-build-complete",
                  },
                },
              ],
            },
      ),
    });
    const event = history.getByTestId("mobile-lumo-plugin-push");
    await event.getByText("构建插件", { exact: true }).waitFor();
    await event.getByText("事件唤醒", { exact: true }).waitFor();
    await event.getByText("构建完成", { exact: true }).waitFor();
    await event.getByText("构建记录", { exact: true }).waitFor();
    await event.getByText("已生成预览文件。", { exact: true }).waitFor();
    assert.equal(await event.getByText("你", { exact: true }).count(), 0);
    pass("插件唤醒同步到手机后保留插件身份、标题和来源");
    fixture.addScheduleConversation();
    fixture.streamReply(
      `我核对了 [任务归属](lumo://open/task/lumo-review) 和 [定时计划](lumo://open/schedule/${fixture.plan.id})。\n\n还可以看 [巡检会话](lumo://open/session/lumo-schedule-chat)、[项目角色](lumo://open/role/reviewer)，完整清单在 [任务中心](lumo://open/task)。\n\n往期入口有 [旧任务](lumo://open/task/missing-task)、[未返回详情的任务](lumo://open/task/empty-task) 和 [旧会话](lumo://open/session/missing-chat)。`,
      true,
    );
    const lumoLink = (name) => reply.getByRole("link", { name, exact: true });
    const withDelayedTaskDetail = async (verify) => {
      const pendingDetail = Promise.withResolvers();
      const reads = fixture.taskReads.length;
      const before = await history.boundingBox();
      fixture.holdTaskDetail = pendingDetail.promise;
      try {
        await lumoLink("任务归属").tap();
        for (let attempt = 0; fixture.taskReads.length === reads && attempt < 120; attempt++)
          await page.waitForTimeout(25);
        assert.deepEqual(fixture.taskReads.slice(reads), ["lumo-review"]);
        assert(await reply.isVisible(), "任务详情还在读取时，应停留在管家会话");
        const toast = page.getByTestId("mobile-lumo-link-toast");
        await toast.filter({ hasText: "正在打开" }).waitFor();
        assert.equal(await toast.evaluate((node) => getComputedStyle(node).position), "absolute");
        assert.deepEqual(await history.boundingBox(), before);
        await capture("opening-task-toast");
        await verify?.();
      } finally {
        fixture.holdTaskDetail = undefined;
        pendingDetail.resolve();
      }
    };
    await withDelayedTaskDetail();
    await page.getByText("验收管家任务归属", { exact: true }).waitFor();
    await button("管理任务").waitFor();
    await page.getByTestId("mobile-lumo-link-toast").waitFor({ state: "detached" });
    await capture("task-link-detail");
    await tab().click();
    await reply.getByRole("button", { name: /查看相关对话/ }).tap();
    await sheet.getByRole("link", { name: "定时计划", exact: true }).tap();
    const planName = page.getByRole("textbox", { name: "计划名称", exact: true });
    await planName.waitFor();
    assert.equal(await planName.inputValue(), fixture.plan.name);
    await tab().click();
    await lumoLink("巡检会话").tap();
    await history.getByText("本轮巡检已核对发布记录。", { exact: true }).waitFor();
    await capture("session-link-detail");
    await tab().click();
    await reply.getByText("项目角色", { exact: true }).waitFor();
    assert.equal(await lumoLink("项目角色").count(), 0);
    await capture("reply-links");
    await lumoLink("旧任务").tap();
    await page.getByRole("alert").filter({ hasText: "任务不存在" }).waitFor();
    assert(await reply.isVisible());
    await lumoLink("未返回详情的任务").tap();
    await page.getByRole("alert").filter({ hasText: "电脑未返回这项任务的详情" }).waitFor();
    assert(await reply.isVisible());
    await lumoLink("旧会话").tap();
    await page.getByRole("alert").filter({ hasText: "电脑上找不到这段会话" }).waitFor();
    assert(await reply.isVisible());
    await withDelayedTaskDetail(() => page.getByRole("tab", { name: "设备", exact: true }).tap());
    // A later response may populate details after the tap, but must not steal the current tab.
    await page.getByText("连接管理", { exact: true }).waitFor();
    await page.waitForTimeout(200);
    assert.match(new URL(page.url()).hash, /^#\/device(?:\?|$)/);
    await tab().tap();
    await reply.getByText("项目角色", { exact: true }).waitFor();
    await lumoLink("任务中心").tap();
    await page.getByText("任务中心", { exact: true }).waitFor();
    await page.getByTestId("task-item-lumo-review").waitFor();
    assert.equal(await page.getByText("任务详情", { exact: true }).count(), 0);
    await tab().tap();
    pass(
      "任务和会话读到详情后才跳转，空回执、失效链接和过期请求不切走当前页面，桌面专属入口显示为普通文字",
    );
    const coldOpen = Promise.withResolvers();
    fixture.holdOpen = coldOpen.promise;
    const previousReads = fixture.conversationReads.length;
    useHub.setState({ sessions: useHub.getState().sessions.filter((s) => s.kind !== "lumo") });
    try {
      await page.reload();
      await loader.waitFor();
      await waitForRead((read) => read.method === "lumo_open");
      assert(await assertLoaderCentered());
      await page.getByRole("tab", { name: "设备", exact: true }).click();
      await tab().click();
      await loader.waitFor();
      assert(await assertLoaderCentered());
    } finally {
      coldOpen.resolve();
      fixture.holdOpen = undefined;
    }
    await welcomePrompt.waitFor();
    await loader.waitFor({ state: "hidden" });
    assert.equal(useHub.getState().sessions.filter((s) => s.kind === "lumo").length, 1);
    assert.deepEqual(
      fixture.conversationReads.slice(previousReads).map((read) => read.method),
      ["lumo_open"],
    );
    pass("首次创建管家时往返标签仍共用同一个请求，加载图标保持居中");
    const failedText = "检查移动端消息操作";
    useHub.setState({
      sessions: useHub.getState().sessions.map((session) =>
        session.kind !== "lumo"
          ? session
          : {
              ...session,
              status: "error",
              messages: [
                {
                  id: "mobile-lumo-failed-user",
                  role: "user",
                  time: Date.now(),
                  status: "error",
                  blocks: [{ id: "failed-text", type: "text", text: failedText }],
                },
              ],
            },
      ),
    });
    const failed = history.locator("#conversation-message-mobile-lumo-failed-user");
    const copy = failed.getByRole("button", { name: "复制消息", exact: true });
    const edit = failed.getByRole("button", { name: "编辑消息", exact: true });
    const retry = failed.getByRole("button", { name: "重试消息", exact: true });
    await retry.waitFor();
    const messageViewport = page.viewportSize();
    for (const viewport of [{ width: 320, height: 568 }, messageViewport]) {
      await page.setViewportSize(viewport);
      const boxes = await Promise.all(
        [failed.getByText(/^\d{2}:\d{2}$/), copy, edit, retry].map((item) => item.boundingBox()),
      );
      assert(boxes.every((box) => box && box.x >= 0 && box.x + box.width <= viewport.width));
      const [time, ...actions] = boxes;
      let right = time.x + time.width;
      for (const action of actions) {
        assert(action.x >= right);
        assert(Math.abs(action.y + action.height / 2 - (time.y + time.height / 2)) <= 1);
        right = action.x + action.width;
      }
    }
    await capture("failed-message-actions");
    const composer = page.getByRole("textbox", { name: "任务消息", exact: true });
    await edit.tap();
    await page.waitForFunction(
      (text) => document.querySelector('[aria-label="任务消息"]')?.value === text,
      failedText,
    );
    await composer.fill("");
    await retry.tap();
    await history.getByText(failedText, { exact: true }).nth(1).waitFor();
    pass("管家失败消息的时间、复制、编辑和重试在窄屏保持同一行，编辑和重试可轻触操作");
    assert.deepEqual(errors, []);
    assert.deepEqual(alerts, []);
    evidence.passed = true;
  } catch (error) {
    evidence.error = String(error);
    await capture("failure");
    throw error;
  } finally {
    await writeFile(join(output, "mobile-lumo-result.json"), JSON.stringify(evidence, null, 2));
  }
}
