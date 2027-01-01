import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
const output = resolve(process.env.LUMO_CONCIERGE_QA_OUTPUT || "work/qa/lumo");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.addInitScript(() => localStorage.setItem("lumo.onboarding.v1", "seen"));
  await page.goto(process.env.LUMO_CONCIERGE_QA_URL || "http://127.0.0.1:1517");
  const entry = page.getByRole("button", { name: "Lumo 统一管家", exact: true });
  const newChat = page.getByRole("button", { name: "新聊天", exact: true });
  const verifySidebarEntry = async () => {
    const avatar = await entry.locator("img.lumo-entry-icon").boundingBox();
    const row = await entry.boundingBox();
    const adjacentRow = await newChat.boundingBox();
    const editSlot = newChat.locator(".sidebar-action-icon");
    const editSlotBounds = await editSlot.boundingBox();
    const editIcon = await editSlot.locator("svg").boundingBox();
    const entryLabel = await entry.locator(".sidebar-action-label").boundingBox();
    const newChatLabel = await newChat.locator(".sidebar-action-label").boundingBox();
    assert.deepEqual([avatar.width, avatar.height], [20, 20], "管家头像应与侧栏图标等大");
    assert.equal(row.width, adjacentRow.width, "管家入口应占满一行");
    assert.equal(row.height, adjacentRow.height, "管家入口应与新聊天等高");
    assert.equal(avatar.x, editSlotBounds.x, "管家头像应与新聊天图标对齐");
    assert.equal(entryLabel.x, newChatLabel.x, "管家名称应与新聊天文字对齐");
    assert.deepEqual([editIcon.width, editIcon.height], [16, 16], "新聊天应使用小号侧栏图标");
    assert.equal(adjacentRow.height, 31, "新聊天应使用紧凑行高");
    assert.equal(await page.getByRole("button", { name: "新建会话选项", exact: true }).count(), 0);
  };
  await entry.waitFor();
  await verifySidebarEntry();
  const mascot = page.getByRole("button", { name: "和 Lumo 打个招呼", exact: true });
  const mascotVisual = mascot.locator("canvas, img");
  const mascotSize = async () => {
    await mascotVisual.waitFor({ timeout: 10000 });
    return mascot.evaluate((element) => ({
      width: element.clientWidth,
      height: element.clientHeight,
    }));
  };
  await entry.click();
  await page.getByRole("heading", { name: "交给 Lumo 来安排" }).waitFor();
  const conciergeMascotSize = await mascotSize();
  const identity = () =>
    page.evaluate(async () => {
      const { useHub } = await import("/src/lib/store.ts");
      return {
        active: useHub.getState().activeSession,
        managers: useHub
          .getState()
          .sessions.filter((s) => s.kind === "lumo")
          .map((s) => s.id),
      };
    });
  const first = await identity();
  assert.equal(first.managers.length, 1);
  await entry.click();
  assert.deepEqual(await identity(), first);
  await page.getByRole("button", { name: "新聊天", exact: true }).click();
  assert.notEqual((await identity()).active, first.active);
  assert.deepEqual(await mascotSize(), conciergeMascotSize);
  await entry.click();
  assert.deepEqual(await identity(), first);
  assert.equal(await page.locator(".chat-list .chat-item").filter({ hasText: "Lumo" }).count(), 0);
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    useHub.getState().update({ notice: "" });
  });
  await page.evaluate(async () => {
    const { useTheme } = await import("/src/lib/theme.ts");
    useTheme.getState().set({ mode: "light" });
  });
  assert.equal(await page.locator(".execution-float").isVisible(), false);
  const titleGap = await page.evaluate(() => {
    const title = document.querySelector(".welcome h1").getBoundingClientRect();
    const description = document.querySelector(".welcome-description").getBoundingClientRect();
    return description.top - title.bottom;
  });
  assert.ok(titleGap >= 10, `Welcome description gap: ${titleGap}`);
  await page.screenshot({ path: join(output, "lumo-entry-light.png") });
  const composer = page.locator(".workbench > .conversation .tiptap");
  await composer.fill("你好");
  assert.equal(await page.locator(".execution-float").isVisible(), false);
  await page.screenshot({ path: join(output, "lumo-draft-light.png") });
  await composer.fill("");
  const paletteFrames = await page.evaluate(async () => {
    const { useTheme } = await import("/src/lib/theme.ts");
    const sample = () =>
      [".lumo-entry", ".quick-start-card", ".composer"].map((selector) => ({
        selector,
        background: getComputedStyle(document.querySelector(selector)).backgroundColor,
      }));
    const frames = [];
    for (const mode of ["dark", "light", "dark"]) {
      useTheme.getState().set({ mode });
      for (let frame = 0; frame < 3; frame++) {
        frames.push({ mode, frame, surfaces: sample() });
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    }
    return frames;
  });
  for (const frame of paletteFrames.filter((frame) => frame.mode === "dark")) {
    for (const surface of frame.surfaces) {
      const channels = surface.background.match(/[\d.]+/g).map(Number);
      assert.ok(
        channels.slice(0, 3).every((channel) => channel < 100),
        JSON.stringify({ frame, surface }),
      );
    }
  }
  const card = page.locator(".quick-start-card").first();
  await card.hover();
  await page.waitForTimeout(200);
  assert.equal(
    await card.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(48, 48, 48)",
  );
  await page.mouse.move(350, 80);
  await page.screenshot({ path: join(output, "lumo-entry-dark.png") });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.reload();
  await entry.click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  assert.equal(
    await page
      .locator(".quick-start-card")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(36, 36, 36)",
  );
  await page.getByRole("button", { name: "新聊天", exact: true }).click();
  await page.locator(".conversation .tiptap").fill("@lumo");
  await page.getByRole("option").filter({ hasText: "统一管家" }).click();
  assert.equal(await page.locator('.conversation [data-id="lumo:guide"]').count(), 1);
  await page.screenshot({ path: join(output, "lumo-project-mention-dark.png") });
  await page.setViewportSize({ width: 900, height: 760 });
  await verifySidebarEntry();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.setViewportSize({ width: 1440, height: 940 });
  await entry.click();
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    const hub = useHub.getState();
    const time = Date.now();
    hub.update({
      sessions: hub.sessions.map((s) =>
        s.kind === "lumo"
          ? {
              ...s,
              messages: [
                {
                  id: "qa-user",
                  role: "user",
                  name: "你",
                  time,
                  blocks: [{ id: "qa-user-body", type: "text", text: "你好" }],
                },
                {
                  id: "qa-reply",
                  role: "assistant",
                  name: "Lumo",
                  time,
                  status: "completed",
                  blocks: [
                    { id: "qa-reply-body", type: "text", text: "你好，有什么需要我处理的？" },
                  ],
                },
              ],
            }
          : s,
      ),
    });
  });
  await page.getByRole("region", { name: "管家派发概览", exact: true }).waitFor();
  await mascot.waitFor({ state: "detached" });
  await page.evaluate(async () => {
    const { useTheme } = await import("/src/lib/theme.ts");
    useTheme.getState().set({ mode: "light" });
  });
  await page.screenshot({ path: join(output, "lumo-conversation-panel-light.png") });
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    const hub = useHub.getState();
    hub.update({
      sessions: hub.sessions.map((s) => (s.kind === "lumo" ? { ...s, messages: [] } : s)),
    });
  });
  await page.getByRole("heading", { name: "交给 Lumo 来安排" }).waitFor();
  await mascotVisual.waitFor();
  assert.equal(await page.locator(".execution-float").isVisible(), false);
  const entryStatus = entry.getByRole("status");
  assert.equal(await entryStatus.count(), 0);
  const entryLabelOffset = () =>
    entry.locator(".lumo-entry-name").evaluate((label) => {
      const entryLeft = label.parentElement.getBoundingClientRect().left;
      return label.getBoundingClientRect().left - entryLeft;
    });
  const idleLabelOffset = await entryLabelOffset();
  const expectRunningLoader = async () => {
    const running = entry.getByRole("status", { name: "Lumo 管家正在执行" });
    const spinner = running.locator("svg");
    await spinner.waitFor();
    assert.equal(await running.innerText(), "", "执行状态只显示转圈图标");
    assert.equal(await spinner.evaluate((icon) => getComputedStyle(icon).animationName), "spin");
  };
  const managerStatus = (status) =>
    page.evaluate(async (status) => {
      const { useHub } = await import("/src/lib/store.ts");
      const hub = useHub.getState();
      hub.update({
        sessions: hub.sessions.map((s) => (s.kind === "lumo" ? { ...s, status } : s)),
      });
    }, status);
  await managerStatus("thinking");
  await expectRunningLoader();
  assert.equal(await entryLabelOffset(), idleLabelOffset, "转圈出现时 Lumo 名称不移位");
  await page.screenshot({ path: join(output, "lumo-running-light.png") });
  await page.evaluate(async () => {
    const { useTheme } = await import("/src/lib/theme.ts");
    useTheme.getState().set({ mode: "dark" });
  });
  await page.screenshot({ path: join(output, "lumo-running-dark.png") });
  await page.getByRole("button", { name: "新聊天", exact: true }).click();
  await expectRunningLoader();
  assert.equal(await entry.evaluate((el) => el.classList.contains("active")), false);
  await page.screenshot({ path: join(output, "lumo-running-other-chat.png") });
  await managerStatus("approval");
  await entryStatus.filter({ hasText: "待你处理" }).waitFor();
  await managerStatus("completed");
  await page.waitForFunction(() => !document.querySelector(".lumo-entry-status"));
  const childStatus = (status, stage) =>
    page.evaluate(
      async ({ status, stage }) => {
        const { useHub } = await import("/src/lib/store.ts");
        const hub = useHub.getState();
        const manager = hub.sessions.find((s) => s.kind === "lumo");
        const child = {
          ...manager,
          id: "qa-delegated-work",
          kind: undefined,
          name: "项目修复执行会话",
          status,
          lumoDelegation: { parentSessionId: manager.id, kind: "task" },
        };
        hub.update({ sessions: [...hub.sessions.filter((s) => s.id !== child.id), child] });
        if (stage) {
          const { useLumoReceipts } = await import("/src/lib/lumo-work-host.ts");
          useLumoReceipts.setState({
            byParent: {
              [manager.id]: [
                {
                  id: child.id,
                  kind: "task",
                  title: child.name,
                  agentId: child.agentId,
                  status,
                  stage,
                },
              ],
            },
          });
        }
      },
      { status, stage },
    );
  await childStatus("thinking");
  await expectRunningLoader();
  await page.screenshot({ path: join(output, "lumo-delegated-running.png") });
  await childStatus("approval");
  await entryStatus.filter({ hasText: "待你处理" }).waitFor();
  await page.screenshot({ path: join(output, "lumo-waiting-approval.png") });
  await childStatus("completed", "done");
  await page.waitForFunction(() => !document.querySelector(".lumo-entry-status"));
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    useHub.getState().update({ sidebarWidth: 200 });
  });
  await managerStatus("thinking");
  await expectRunningLoader();
  assert.equal(
    await entry.evaluate((el) => el.scrollWidth > el.clientWidth),
    false,
    "Lumo 状态在最窄侧栏溢出",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await entryStatus.locator("svg").evaluate((icon) => getComputedStyle(icon).animationName),
    "none",
  );
  await managerStatus("completed");
  await entryStatus.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "ui-result.json"),
    JSON.stringify(
      {
        passed: true,
        persistentEntry: true,
        reopenAfterOtherChat: true,
        noDuplicateListEntry: true,
        lightAndDark: true,
        paletteFrames,
        darkPersistedOnReload: true,
        hoverPreserved: true,
        conciergeMention: true,
        narrowWindow: true,
        noPageErrors: true,
        managerRunningStatus: true,
        runningSpinnerOnly: true,
        entryLabelPositionStable: true,
        reducedMotionRespected: true,
        statusPersistsInOtherChat: true,
        delegatedRunningStatus: true,
        approvalStatus: true,
        completedStatusCleared: true,
        statusFitsNarrowSidebar: true,
        noHorizontalOverflow: true,
        welcomeDescriptionGap: titleGap,
        emptyConciergeMascot: true,
        emptyConciergeFloatHidden: true,
        unsentDraftFloatHidden: true,
        floatShownAfterConversation: true,
        floatHiddenAfterReturningToEmpty: true,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log("PASS Lumo UI");
} finally {
  await browser.close();
}
