import assert from "node:assert/strict";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
export async function verifyBottomButton(page) {
  const button = page.getByRole("button", { name: "滚动到最新消息", exact: true });
  const area = page.locator(".conversation-scroll");
  const setMessages = async (count) =>
    page.evaluate((count) => {
      const h = window.__qa.hub;
      h.setState({
        sessions: h.getState().sessions.map((s) => ({
          ...s,
          status: "completed",
          messages: Array.from({ length: count }, (_, i) => ({
            id: "bottom-" + i,
            role: "user",
            name: "你",
            time: i,
            blocks: [
              {
                id: "text-" + i,
                type: "text",
                text:
                  count === 1 ? "一条短消息" : "历史消息 " + i + "\n完整保留消息正文。".repeat(12),
              },
            ],
          })),
        })),
      });
    }, count);
  await setMessages(0);
  await area.hover();
  for (const delta of [-600, 600, -10, 10]) {
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(80);
    assert.equal(await button.count(), 0, "empty welcome must never show return button");
  }
  await setMessages(1);
  await page.waitForTimeout(150);
  assert(await area.evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
  for (const delta of [-600, 600]) {
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(80);
    assert.equal(await button.count(), 0, "short history must not show return button");
  }
  await setMessages(40);
  await page.waitForTimeout(200);
  assert.equal(await button.count(), 0);
  await area.hover();
  await page.mouse.wheel(0, -500);
  await button.waitFor();
  await button.click();
  await page.waitForTimeout(100);
  assert.equal(await button.count(), 0);
  await area.hover();
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(100);
  assert.equal(await button.count(), 0, "wheel at bottom must not show button");
  await page.mouse.wheel(0, -500);
  await button.waitFor();
  await setMessages(1);
  await page.waitForTimeout(200);
  assert.equal(await button.count(), 0, "shrinking history must clear stale button");
  console.log(
    "PASS return button uses actual overflow/distance: empty, short, long, wheel at bottom, click and content shrink",
  );
}
export async function verifyRoleDirectory(page, output) {
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      roles: Array.from({ length: 52 }, (_, i) => ({
        id: "catalog-" + i,
        name: "协作角色 " + i,
        agentId: "codex",
        profileId: "",
        identity: "负责项目协作",
        color: "#777",
      })),
      sessions: h.getState().sessions.map((s) => ({
        ...s,
        mode: "single",
        messages: [],
        roleIds: [],
        teamRun: undefined,
        status: "idle",
      })),
    });
  });
  const composer = page.locator(".composer");
  const trigger = page
    .locator(".context-bar")
    .getByRole("button", { name: "会话模式", exact: true });
  const input = page.getByRole("textbox", { name: "任务输入", exact: true });
  const send = page.getByRole("button", { name: "发送任务", exact: true });
  const search = page.getByRole("searchbox", { name: "搜索角色", exact: true });
  const directory = page.getByRole("dialog").filter({ has: search });
  const modes = page.getByRole("dialog", { name: "会话模式", exact: true });
  const modeButton = (name) => modes.getByRole("button", { name, exact: true });
  const chooseMode = async (name) => {
    await trigger.click();
    await modeButton(name).click();
  };
  const finishTeamTask = async (phase, tasks = [], error) => {
    const started = await page.waitForFunction((phase) => {
      const session = window.__qa.hub.getState().sessions[0];
      const run = session.teamRun;
      return (
        run &&
        session.messages.find(
          (message) =>
            message.teamRunId === run?.id &&
            message.status === "thinking" &&
            run.tasks.some((task) => task.id === message.teamTaskId && task.phase === phase) &&
            window.__calls.some(
              ({ command, args }) =>
                command === "run_agent" && args.request.runId === message.runId,
            ),
        )?.runId
      );
    }, phase);
    await page.evaluate(
      ({ runId, phase, tasks, error }) => {
        const { id: sessionId } = window.__qa.hub.getState().sessions[0];
        if (error) {
          window.__qa.event({ sessionId, runId, kind: "done", data: { status: "error", error } });
          return;
        }
        const control = { state: phase === "review" ? "complete" : "continue", tasks };
        window.__qa.event({
          sessionId,
          runId,
          kind: "text",
          data: {
            id: "answer",
            text: `执行完成\n<lumo-team>${JSON.stringify(control)}</lumo-team>`,
          },
        });
        window.__qa.event({ sessionId, runId, kind: "done", data: { status: "completed" } });
      },
      { runId: await started.jsonValue(), phase, tasks, error },
    );
    return started.jsonValue();
  };
  const plannedTasks = (count) =>
    Array.from({ length: count }, (_, index) => ({
      id: `check-${index}`,
      title: `核对交付证据 ${index}`,
      instruction: "读取并核对指定证据",
      roleId: index === 0 ? "catalog-12" : "catalog-34",
      access: "read",
      paths: [],
      dependsOn: index === 0 ? [] : [`check-${index - 1}`],
    }));
  await trigger.getByText("普通对话", { exact: true }).waitFor();
  assert.equal(
    await composer.locator(".composer-bottom").getByRole("button", { name: /角色/ }).count(),
    0,
  );
  await composer.screenshot({ path: resolve(output, "role-directory-composer-light.png") });
  await trigger.click();
  await modeButton("角色模式").waitFor();
  assert.deepEqual(await modes.getByRole("button").allTextContents(), ["普通对话", "角色模式"]);
  await modeButton("角色模式").click();
  await directory.waitFor();
  assert.equal(await directory.locator(".role-directory-row").count(), 52);
  const automatic = directory.getByRole("button", { name: "自动分工", exact: true });
  await automatic.waitFor();
  await page.mouse.move(0, 0);
  const searchAppearance = () =>
    search.evaluate((input) => {
      const field = getComputedStyle(input.parentElement);
      const control = getComputedStyle(input);
      return {
        background: field.backgroundColor,
        border: field.borderColor,
        inputBackground: control.backgroundColor,
        inputBorder: control.borderWidth,
        outlines: [field.outlineStyle, control.outlineStyle],
        shadows: [field.boxShadow, control.boxShadow],
      };
    });
  const verifySearchSurface = async () => {
    await directory.getByRole("button", { name: "返回会话模式", exact: true }).focus();
    await page.mouse.move(0, 0);
    const resting = await searchAppearance();
    await search.hover();
    const hovered = await searchAppearance();
    await page.mouse.move(0, 0);
    await search.focus();
    const focused = await searchAppearance();
    assert.notEqual(focused.background, resting.background);
    assert.equal(focused.background, hovered.background);
    assert.equal(focused.border, resting.border);
    assert.equal(focused.inputBackground, "rgba(0, 0, 0, 0)");
    assert.equal(focused.inputBorder, "0px");
    assert.deepEqual(focused.outlines, ["none", "none"]);
    assert.deepEqual(focused.shadows, ["none", "none"]);
  };
  await verifySearchSurface();
  await search.fill("不匹配任何角色");
  await directory.getByText("未找到匹配的角色", { exact: true }).waitFor();
  await search.fill("协作角色 12");
  assert.equal(await directory.locator(".role-directory-row").count(), 1);
  const match = directory.locator(".role-directory-row");
  const more = match.getByRole("button", { name: "更多操作 · 协作角色 12", exact: true });
  await match.getByRole("button", { name: "与 协作角色 12 对话", exact: true }).waitFor();
  assert.equal(await match.getByRole("button").count(), 2);
  const alignment = await match.evaluate((row) => {
    const top = (selector) => row.querySelector(selector).getBoundingClientRect().top;
    return [top('input[type="checkbox"]'), top(".identity-avatar"), top("strong")];
  });
  assert(
    Math.max(...alignment) - Math.min(...alignment) <= 4,
    "role selection, avatar and name align at the top",
  );
  await directory.screenshot({ path: resolve(output, "role-directory-search.png") });
  await more.click();
  const menu = page.getByRole("menu");
  for (const name of ["给此角色派活", "工作记录与资料", "编辑角色"])
    await menu.getByRole("menuitem", { name, exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });

  await directory.getByRole("checkbox", { name: "选择角色 协作角色 12" }).check();
  await directory.getByRole("button", { name: "使用此角色", exact: true }).waitFor();
  assert.equal(await automatic.count(), 0);
  await search.fill("协作角色 34");
  await directory.getByRole("checkbox", { name: "选择角色 协作角色 34" }).check();
  await directory.getByRole("button", { name: "从 2 个角色中分工", exact: true }).click();
  await directory.waitFor({ state: "hidden" });
  await trigger.getByText("2 个角色", { exact: true }).waitFor();
  assert.equal(await trigger.getAttribute("data-mode"), "team");
  const avatars = trigger.locator(".identity-avatar");
  assert.equal(await avatars.count(), 2);
  const [firstAvatar, secondAvatar] = await Promise.all([
    avatars.nth(0).boundingBox(),
    avatars.nth(1).boundingBox(),
  ]);
  assert(secondAvatar.x > firstAvatar.x && secondAvatar.x < firstAvatar.x + firstAvatar.width);
  assert.equal(await input.locator('[data-type="mention"]').count(), 0);
  assert.equal(await send.isDisabled(), true);
  await input.fill("请让所选角色一起完成任务");
  await page.evaluate(() => (window.__autoComplete = false));
  await send.click();
  const fiveTasks = plannedTasks(5);
  await finishTeamTask("plan", fiveTasks);
  for (let index = 0; index < fiveTasks.length; index++) await finishTeamTask("work");
  await finishTeamTask("review");
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions[0].teamRun?.status === "complete",
  );
  const run = await page.evaluate(() => window.__qa.hub.getState().sessions[0].teamRun);
  assert.equal(run.directed, false);
  assert.deepEqual(
    run.tasks.filter(({ phase }) => phase === "work").map(({ roleId }) => roleId),
    fiveTasks.map(({ roleId }) => roleId),
  );
  assert.equal(await input.locator('[data-type="mention"]').count(), 0);
  await trigger.getByText("角色模式", { exact: true }).waitFor();
  assert.equal(await trigger.getAttribute("data-mode"), "team");
  await chooseMode("角色模式");
  await search.fill("协作角色 12");
  assert.equal(
    await directory.getByRole("checkbox", { name: "选择角色 协作角色 12" }).isChecked(),
    false,
  );
  await automatic.click();
  await directory.waitFor({ state: "hidden" });

  await page.evaluate(() => {
    const hub = window.__qa.hub;
    const [session] = hub.getState().sessions;
    hub.setState({
      sessions: [
        {
          ...session,
          queuedMessages: [
            {
              ...session.messages.find((message) => message.role === "user"),
              id: "queued-role-assignment",
              blocks: [{ id: "text", type: "text", text: "核对待办 @协作角色 12 @协作角色 34" }],
            },
          ],
        },
      ],
    });
  });
  await page.getByRole("button", { name: "编辑任务", exact: true }).click();
  await input.locator('[data-type="mention"]').nth(1).waitFor();
  await input.press("Home");
  await page.keyboard.insertText("优先 ");
  const before = run.id;
  await send.click();
  await finishTeamTask("plan", plannedTasks(1));
  await finishTeamTask("work");
  await finishTeamTask("review");
  await page.waitForFunction((previous) => {
    const current = window.__qa.hub.getState().sessions[0].teamRun;
    return current?.id !== previous && current?.status === "complete";
  }, before);
  const queuedRun = await page.evaluate(() => window.__qa.hub.getState().sessions[0].teamRun);
  assert.equal(queuedRun.directed, false);
  assert.deepEqual(
    queuedRun.tasks.filter(({ phase }) => phase === "work").map(({ roleId }) => roleId),
    ["catalog-12"],
  );
  assert.deepEqual(queuedRun.availableRoleIds, ["catalog-12", "catalog-34"]);

  const fourRoles = [12, 22, 34, 45];
  await chooseMode("角色模式");
  for (const index of fourRoles) {
    await search.fill(`协作角色 ${index}`);
    await directory.getByRole("checkbox", { name: `选择角色 协作角色 ${index}` }).check();
  }
  await directory.getByRole("button", { name: "从 4 个角色中分工", exact: true }).click();
  await directory.waitFor({ state: "hidden" });
  const fourRoleLabel = trigger.getByText("4 个角色", { exact: true });
  await fourRoleLabel.waitFor();
  await input.fill("让四个角色协作检查项目");
  await send.click();
  await page.waitForFunction((indices) => {
    const session = window.__qa.hub.getState().sessions[0];
    const run = session.teamRun;
    const draft = localStorage.getItem(`lumo.composer.draft.v1:chat:${session.id}`);
    return (
      run?.status === "active" &&
      run.tasks.length === 1 &&
      run.tasks[0].phase === "plan" &&
      indices.every((index) => run.availableRoleIds.includes(`catalog-${index}`)) &&
      session.messages.some((message) => message.teamRunId === run.id && message.runId) &&
      !JSON.parse(draft || "{}").roleSelection
    );
  }, fourRoles);
  const progress = page.locator(".team-progress-bar");
  await progress.getByText("尚未派工", { exact: true }).waitFor();
  await finishTeamTask("plan", plannedTasks(1));
  await progress.getByText("已完成 0 / 1 项任务", { exact: true }).waitFor();
  await progress.getByText("1 项执行中", { exact: true }).waitFor();
  await fourRoleLabel.waitFor();
  assert.equal(await avatars.count(), 2);
  const [front, back] = await Promise.all([
    avatars.nth(0).boundingBox(),
    avatars.nth(1).boundingBox(),
  ]);
  assert(back.x > front.x && back.x < front.x + front.width);
  assert.equal(await input.locator('[data-type="mention"]').count(), 0);
  await chooseMode("角色模式");
  await directory.getByText("本轮已选 4 个角色 · 1 个已参与", { exact: true }).waitFor();
  for (const index of fourRoles) {
    await search.fill(`协作角色 ${index}`);
    const checkbox = directory.getByRole("checkbox", { name: `选择角色 协作角色 ${index}` });
    assert.equal(await checkbox.isChecked(), true);
    assert.equal(await checkbox.isDisabled(), true);
  }
  await page.keyboard.press("Escape");
  await directory.waitFor({ state: "hidden" });
  const attemptsBeforeRetry = () =>
    page.evaluate(() => {
      const session = window.__qa.hub.getState().sessions[0];
      return {
        users: session.messages.filter(({ role }) => role === "user").map(({ id }) => id),
        plan: session.teamRun.tasks.find(({ phase }) => phase === "plan"),
      };
    });
  const beforeRetry = await attemptsBeforeRetry();
  const failure = "DevEco Code 在建立 ACP 连接时超时，任务尚未发送。请在会话中重试。";
  const failedRun = await finishTeamTask("work", [], failure);
  const failedReply = page.locator("article.message.assistant").filter({ hasText: failure });
  const failedReplyId = await failedReply.getAttribute("data-message-id");
  const reply = page.locator(`article.message.assistant[data-message-id="${failedReplyId}"]`);
  const messageIds = () =>
    page.evaluate(() => window.__qa.hub.getState().sessions[0].messages.map(({ id }) => id));
  const originalIds = await messageIds();
  const retry = reply.getByRole("button", { name: "重试", exact: true });
  await retry.click();
  await fourRoleLabel.waitFor();
  assert.equal(await avatars.count(), 2);
  await progress.getByText("1 项执行中", { exact: true }).waitFor();
  await reply.getByText("正在工作", { exact: true }).waitFor();
  assert.deepEqual(await messageIds(), originalIds, "Retry must reuse the failed reply's slot");
  assert.equal(await retry.count(), 0, "A running attempt cannot be retried again");
  const secondFailure = "第二次尝试连接失败，请重试。";
  const secondRun = await finishTeamTask("work", [], secondFailure);
  assert.notEqual(secondRun, failedRun);
  await reply.getByText(secondFailure, { exact: true }).waitFor();
  await retry.click();
  await reply.getByText("正在工作", { exact: true }).waitFor();
  assert.deepEqual(await messageIds(), originalIds);

  const planReply = page.locator(
    `article.message.assistant[data-message-id="${beforeRetry.plan.messageId}"]`,
  );
  await planReply.getByRole("button", { name: "消息操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "移除这条消息", exact: true }).click();
  const removal = page.getByRole("dialog", { name: "移除消息", exact: true });
  await removal.getByRole("button", { name: "移除消息", exact: true }).click();
  await planReply.waitFor({ state: "detached" });
  await progress.getByText("1 项执行中", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate((id) => {
      const session = window.__qa.hub.getState().sessions[0];
      return session.messages.find((message) => message.id === id)?.removedFromConversation;
    }, beforeRetry.plan.messageId),
    true,
  );
  assert.notEqual(await finishTeamTask("work"), secondRun);
  await reply.getByText("执行完成", { exact: true }).waitFor();
  await finishTeamTask("review");
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions[0].teamRun?.status === "complete",
  );
  await trigger.getByText("角色模式", { exact: true }).waitFor();
  await progress.getByText("已完成 1 / 1 项任务", { exact: true }).waitFor();
  assert.deepEqual(
    await attemptsBeforeRetry(),
    beforeRetry,
    "Retry must reuse the plan and request",
  );
  await page.evaluate(() => (window.__autoComplete = true));

  await chooseMode("角色模式");
  await directory.getByRole("button", { name: "新建角色", exact: true }).click();
  const create = page.getByRole("dialog", { name: "创建一个团队角色" });
  await create.getByRole("textbox", { name: "角色名称" }).fill("手动新增验收角色");
  await create.getByRole("textbox", { name: "角色身份与能力" }).fill("核对交付和运行结果");
  await create.getByRole("button", { name: "保存角色" }).click();
  await create.waitFor({ state: "hidden" });
  await chooseMode("角色模式");
  assert.equal(await directory.locator(".role-directory-row").count(), 53);
  await search.fill("手动新增验收角色");
  assert.equal(
    await directory.getByRole("checkbox", { name: "选择角色 手动新增验收角色" }).isEnabled(),
    true,
  );
  await directory.getByRole("button", { name: "更多操作 · 手动新增验收角色" }).click();
  await menu.getByRole("menuitem", { name: "编辑角色", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "编辑团队角色", exact: true });
  assert.equal(
    await edit.getByRole("textbox", { name: "角色名称" }).inputValue(),
    "手动新增验收角色",
  );
  await edit.getByRole("button", { name: "取消", exact: true }).click();
  await page.evaluate(() =>
    window.__qa.hub.setState({
      sessions: window.__qa.hub
        .getState()
        .sessions.map((s) => ({ ...s, teamRun: undefined, roleIds: [], status: "thinking" })),
    }),
  );
  await chooseMode("角色模式");
  await search.fill("协作角色 12");
  assert.equal(
    await directory.getByRole("checkbox", { name: "选择角色 协作角色 12" }).isDisabled(),
    true,
  );
  await more.click();
  assert.equal(
    await menu.getByRole("menuitem", { name: "编辑角色", exact: true }).isDisabled(),
    true,
  );
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await composer.screenshot({ path: resolve(output, "role-directory-composer-dark.png") });
  await page.evaluate(() => window.__qa.hub.setState({ sidebarCollapsed: true, tool: null }));
  await page.setViewportSize({ width: 540, height: 844 });
  await trigger.waitFor();
  const bounds = await trigger.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 540);
  assert(bounds.height <= 32 && bounds.width <= 130, "composer mode trigger must stay compact");
  await chooseMode("角色模式");
  await directory.waitFor();
  const menuBounds = await directory.boundingBox();
  assert(menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= 540);
  await verifySearchSurface();
  await search.fill("协作角色 12");
  assert.equal(await directory.locator(".role-directory-row").count(), 1);
  await directory.screenshot({ path: resolve(output, "role-directory-search-dark.png") });
  await page.screenshot({ path: resolve(output, "role-directory-narrow.png") });
  await page.keyboard.press("Escape");
  assert.deepEqual(await page.evaluate(() => window.__qa.hub.getState().sessions[0].roleIds), []);

  await page.evaluate(() => {
    const hub = window.__qa.hub;
    const [session] = hub.getState().sessions;
    hub.setState({
      sessions: [{ ...session, status: "idle", messages: [], queuedMessages: [] }],
    });
  });
  await input.fill("这是原有草稿");
  await input.press("End");
  await page.keyboard.type(" @");
  await page.getByRole("option").filter({ hasText: "协作角色 0" }).click();
  const draftedText = await input.innerText();
  await chooseMode("角色模式");
  await search.fill("协作角色 12");
  await directory.getByRole("checkbox", { name: "选择角色 协作角色 12" }).check();
  await directory.getByRole("button", { name: "使用此角色", exact: true }).click();
  await directory.waitFor({ state: "hidden" });
  await trigger.getByText("协作角色 12", { exact: true }).waitFor();
  assert.equal(await trigger.getAttribute("data-mode"), "role");
  assert.equal(await avatars.count(), 1);
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().sessions[0].mode), "single");
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), "qa");
  assert.equal(await input.innerText(), draftedText);
  assert.equal(await input.locator('[data-type="mention"]').count(), 1);
  await input.fill("请复核当前项目");
  await send.click();
  await page.waitForFunction(() =>
    window.__qa.hub
      .getState()
      .sessions[0].messages.some(
        (message) => message.roleId === "catalog-12" && message.status === "completed",
      ),
  );
  assert.deepEqual(
    await page.evaluate(
      () =>
        window.__qa.hub.getState().sessions[0].messages.find((message) => message.role === "user")
          .directRoleIds,
    ),
    ["catalog-12"],
  );
  const roleHeading = page.locator("article.message.assistant .message-heading").last();
  await roleHeading.getByText("协作角色 12", { exact: true }).waitFor();
  assert.doesNotMatch(await roleHeading.innerText(), /按指定角色执行/);
  assert.match(await trigger.innerText(), /协作角色 12/);
  await input.fill("请继续核对项目交付");
  await send.click();
  await page.waitForFunction(
    () =>
      window.__qa.hub
        .getState()
        .sessions[0].messages.filter(
          (message) => message.roleId === "catalog-12" && message.status === "completed",
        ).length === 2,
  );
  await input.fill("这条草稿保留给普通对话");
  await chooseMode("普通对话");
  await trigger.getByText("普通对话", { exact: true }).waitFor();
  assert.equal(await avatars.count(), 0);
  assert.equal(await input.innerText(), "这条草稿保留给普通对话");
  await input.clear();

  await page.setViewportSize({ width: 1440, height: 950 });
  const lastReply = page.locator("article.message.assistant").last();
  const verificationTime = await page.evaluate(() => {
    const hub = window.__qa.hub;
    const session = hub.getState().sessions[0];
    const reply = session.messages.findLast((message) => message.role === "assistant");
    const updatedAt = Date.now() - 37000;
    window.__roleSiteReceipt = {
      commandId: reply.runId,
      sessionId: session.id,
      kind: "agent.run",
      status: "succeeded",
      updatedAt,
    };
    hub.setState({
      sessions: [
        {
          ...session,
          messages: session.messages.map((message) =>
            message.id === reply.id
              ? {
                  ...message,
                  roleExecutionSite: {
                    runId: reply.runId,
                    directory: "/qa/previous-project",
                    additionalDirectories: ["/qa/previous-components"],
                    isolation: "project",
                    locationSource: "workspace",
                  },
                }
              : message,
          ),
        },
      ],
    });
    return new Date(updatedAt).toISOString();
  });
  await lastReply.getByRole("button", { name: "查看执行详情", exact: true }).click();
  const executionSite = page.getByRole("region", { name: "执行现场", exact: true });
  await executionSite.locator("dd").filter({ hasText: "本轮执行完成" }).waitFor();
  assert.equal(await executionSite.locator("time").getAttribute("datetime"), verificationTime);
  assert.equal(await executionSite.getByText("共享项目目录", { exact: true }).count(), 1);
  assert.deepEqual(await executionSite.locator("code").allTextContents(), [
    "/qa/previous-project",
    "/qa/previous-components",
  ]);
  await page.getByRole("button", { name: "关闭标签页：执行详情", exact: true }).click();
  const collapseTools = page.getByRole("button", { name: "收起工具面板", exact: true });
  if (await collapseTools.isVisible()) await collapseTools.click();

  await lastReply.getByRole("button", { name: "消息操作" }).click();
  await page.getByRole("menuitem", { name: "继续问 协作角色 12", exact: true }).click();
  await input.locator('[data-type="mention"]').waitFor();
  await page.getByRole("group", { name: "引用", exact: true }).waitFor();
  await lastReply.getByRole("button", { name: "消息操作" }).click();
  await page.getByRole("menuitem", { name: "继续问 协作角色 12", exact: true }).click();
  assert.equal(await composer.locator(".text-reference-chip").count(), 1);
  await input.press("End");
  await page.keyboard.insertText("补充审阅问题");
  await send.click();
  await page.waitForFunction(() => {
    const session = window.__qa.hub.getState().sessions[0];
    return (
      session.messages.filter((item) => item.roleId === "catalog-12" && item.status === "completed")
        .length === 3
    );
  });
  assert.equal(
    await page.evaluate(
      () =>
        window.__qa.hub
          .getState()
          .sessions[0].messages.findLast((message) => message.role === "user")
          .blocks.filter((block) => block.textReference).length,
    ),
    1,
  );
  assert.equal(await input.locator('[data-type="mention"]').count(), 0);
  const replyId = await lastReply.getAttribute("data-message-id");
  await lastReply.getByRole("button", { name: "消息操作" }).click();
  await page.getByRole("menuitem", { name: "转为任务…", exact: true }).click();
  const task = page.getByRole("dialog", { name: "给角色派活", exact: true });
  await task.getByText("协作角色 12", { exact: true }).waitFor();
  await task.getByRole("button", { name: "存为待办", exact: true }).click();
  await page.waitForFunction(
    (id) =>
      window.__calls.some(
        ({ command, args }) =>
          command === "task_inbox_from_session" &&
          args.messageId === id &&
          args.proposal.draft.automation.roleId === "catalog-12" &&
          args.linked === false,
      ),
    replyId,
  );
  await task.waitFor({ state: "hidden" });
  await page.evaluate(() => {
    const hub = window.__qa.hub;
    hub.setState({
      page: "workbench",
      activeSession: "qa",
      activeWorkspace: "a",
      sidebarCollapsed: true,
    });
  });

  const openRolePicker = async () => {
    await page
      .getByRole("banner")
      .getByRole("button", { name: "新建会话", exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "单角色", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "单角色会话", exact: true });
    await picker.getByRole("combobox", { name: "选择角色", exact: true }).click();
    await page.getByRole("option", { name: "协作角色 12", exact: true }).click();
    return picker;
  };
  const rolePicker = await openRolePicker();
  await rolePicker.getByRole("button", { name: "新建角色会话", exact: true }).click();
  await rolePicker.waitFor({ state: "hidden" });
  await page.locator(".fixed-role-label").getByText("协作角色 12", { exact: true }).waitFor();
  const firstTopic = await page.evaluate(() => window.__qa.hub.getState().activeSession);
  await page.evaluate(() => (window.__autoComplete = false));
  await input.fill("核对独立项目的一件事");
  await send.click();
  await page.waitForFunction((id) => window.__request?.sessionId === id, firstTopic);
  assert.equal(await page.evaluate(() => window.__request.requestTitle), true);
  await page.evaluate(() => {
    const { sessionId, runId } = window.__request;
    window.__qa.event({ sessionId, runId, kind: "session_title", data: { title: "独立主题复核" } });
    window.__qa.event({ sessionId, runId, kind: "text", data: { id: "answer", text: "核对完成" } });
    window.__qa.event({ sessionId, runId, kind: "done", data: { status: "completed" } });
    window.__autoComplete = true;
  });
  await page.waitForFunction((id) => {
    const chat = window.__qa.hub.getState().sessions.find((entry) => entry.id === id);
    return (
      chat?.name === "独立主题复核" &&
      chat.messages.some((reply) => reply.roleId === "catalog-12" && reply.status === "completed")
    );
  }, firstTopic);
  const secondPicker = await openRolePicker();
  await secondPicker.getByRole("button", { name: "新建角色会话", exact: true }).click();
  await secondPicker.waitFor({ state: "hidden" });
  const secondTopic = await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    const chat = hub.sessions.find((entry) => entry.id === hub.activeSession);
    return { id: chat.id, role: chat.fixedRoleId, messages: chat.messages.length };
  });
  assert.notEqual(secondTopic.id, firstTopic);
  assert.equal(secondTopic.role, "catalog-12");
  assert.equal(secondTopic.messages, 0);
  const recentPicker = await openRolePicker();
  await recentPicker.getByRole("button", { name: "继续最近会话", exact: true }).click();
  await recentPicker.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeSession), secondTopic.id);

  await page.evaluate(() => window.__qa.hub.setState({ activeSession: "qa" }));
  await lastReply.getByRole("button", { name: "消息操作" }).click();
  await page.getByRole("menuitem", { name: "带这条回复另开角色会话", exact: true }).click();
  await page.getByRole("group", { name: "引用", exact: true }).waitFor();
  const referencedTopic = await page.evaluate(() => {
    const hub = window.__qa.hub.getState();
    const chat = hub.sessions.find((entry) => entry.id === hub.activeSession);
    return { id: chat.id, role: chat.fixedRoleId, messages: chat.messages.length };
  });
  assert.notEqual(referencedTopic.id, secondTopic.id);
  assert.equal(referencedTopic.role, "catalog-12");
  assert.equal(referencedTopic.messages, 0);

  await page.evaluate(() => {
    const hub = window.__qa.hub;
    const session = hub.getState().sessions.find((entry) => entry.id === "qa");
    hub.setState({
      activeSession: session.id,
      sessions: [{ ...session, roleIds: ["catalog-12"], inboxId: "role-task" }],
    });
  });
  await page.locator(".fixed-role-label").getByText("协作角色 12", { exact: true }).waitFor();
  assert.equal(await trigger.count(), 0);
  assert.equal(await page.getByRole("combobox", { name: "选择 Agent", exact: true }).count(), 0);

  await page.evaluate(() => {
    const hub = window.__qa.hub;
    hub.setState({
      roles: [],
      activeSession: "qa",
      sessions: hub
        .getState()
        .sessions.map((s) => ({ ...s, inboxId: undefined, status: "idle", mode: "single" })),
    });
  });
  await chooseMode("角色模式");
  await directory.getByRole("searchbox", { name: "搜索角色", exact: true }).waitFor();
  assert.equal(await directory.getByRole("button", { name: "新建角色" }).isEnabled(), true);
  console.log(
    "PASS two composer modes: one searchable role directory, fixed single-role and next-turn team dispatch, avatar previews, normal draft retention, compact row actions, role creation, busy browsing, dark and narrow layouts",
  );
  console.log(
    "PASS fixed-role chats: anchored follow-up, independent task source, separate topics, continued recent chat",
  );
}
export async function verifyNovember19Fixes(page, output) {
  const checks = [];
  // Select a directory through the real editor suggestion popup, then type.
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      resources: [
        {
          id: "shared-skill",
          kind: "skill",
          name: "交付技能",
          path: "/qa/library/skills/demo/SKILL.md",
          content: "demo",
          enabled: true,
        },
      ],
      sessions: h
        .getState()
        .sessions.map((s) => ({ ...s, messages: [], agentId: "codex", status: "idle" })),
    });
  });
  const input = page.getByRole("textbox", { name: "任务输入", exact: true });
  await input.click();
  await page.keyboard.type("@");
  await page.getByRole("option").filter({ hasText: "交付技能" }).click();
  await page.keyboard.type(" continue typing with reference");
  assert.equal(await input.locator('[data-type="mention"]').count(), 1);
  assert.equal(await page.locator(".composer-contexts").count(), 0);
  checks.push("inline skill reference remains single during typing without duplicate chips");
  // A folder drag inserts the same inline mention and does not create a second
  // list above the editor. Subsequent typing retains exactly one directory ID.
  await input.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.evaluate(() =>
    window.__qaNativeDrop({
      payload: { type: "drop", paths: ["/qa/a/folder"], position: { x: 600, y: 350 } },
    }),
  );
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="任务输入"] [data-type="mention"]'),
  );
  await input.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" test folder reference");
  assert.equal(await input.locator('[data-type="mention"]').count(), 1);
  assert.equal(await page.locator(".composer-contexts").count(), 0);
  checks.push("folder reference is inline and remains single during repeated keystrokes");
  await input.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("@folder");
  await page.getByRole("option").filter({ hasText: "folder/" }).click();
  await page.keyboard.type(" repeated keystrokes");
  assert.equal(await input.locator('[data-type="mention"]').count(), 1);
  assert.equal(await page.locator(".composer-contexts").count(), 0);
  checks.push("directory selected with @ does not accumulate duplicate references");
  // Model selection survives switching Agent and a browser reload.
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Cursor", exact: true }).click();
  await page.waitForTimeout(400);
  const picker = page.locator(".model-picker").first();
  await picker.locator("button").first().click();
  await page.getByRole("option").filter({ hasText: "模型 B" }).click();
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Cursor", exact: true }).click();
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions[0].nativeModel === "model-b",
  );
  checks.push("Agent switches restore the last chosen model");
  await page.screenshot({ path: resolve(output, "nov19-references-model.png") });
  await page.reload();
  await page.getByRole("textbox", { name: "任务输入", exact: true }).waitFor();
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Cursor", exact: true }).click();
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions[0].nativeModel === "model-b",
  );
  checks.push("model preference survives page reload");
  // User-visible removal requires a confirmation and invokes native management.
  await page.evaluate(() => {
    const h = window.__qa.hub;
    h.setState({
      page: "settings",
      resources: [
        {
          id: "mcp-remove",
          kind: "mcp",
          name: "移除测试",
          path: "/qa/library/mcp/remove.json",
          content: '{"mcpServers":{}}',
          enabled: true,
        },
      ],
    });
  });
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "MCP 工具", exact: true })
    .click();
  await page.getByRole("button", { name: "移除 移除测试", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "确认移除", exact: true }).click();
  await page.waitForFunction(() => window.__calls.some((c) => c.command === "remove_resource"));
  assert.equal(await page.getByRole("button", { name: "移除 移除测试", exact: true }).count(), 0);
  checks.push("MCP resource removal confirmation invokes native removal and removes card");
  await writeFile(
    resolve(output, "nov19-fixes.json"),
    JSON.stringify({ passed: true, checks }, null, 2),
  );
  console.log("NOV19_FIXES", JSON.stringify(checks));
}

export async function verifySnapshotPerformance(page, output) {
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const result = await page.evaluate(async () => {
    const source = {
      version: 1,
      sessions: Array.from({ length: 16 }, (_, i) => ({
        id: "s" + i,
        messages: Array.from({ length: 80 }, (_, j) => ({
          id: "m" + j,
          blocks: [{ type: "tool", text: "原始工具输出 abcdefghijklmnop\n".repeat(500) }],
        })),
      })),
    };
    // Warm the Worker so startup cost is recorded separately from repeated saves.
    const coldStart = performance.now();
    await window.__qa.encodeSnapshot({ warm: true });
    const workerStartupMs = performance.now() - coldStart;
    const started = performance.now();
    const baseline = new TextEncoder().encode(JSON.stringify(source));
    const mainThreadEncodeMs = performance.now() - started;
    const frames = [];
    let recording = true;
    let last = performance.now();
    const frame = () => {
      const now = performance.now();
      frames.push(now - last);
      last = now;
      if (recording) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    const workerStart = performance.now();
    const bytes = await window.__qa.encodeSnapshot(source);
    const workerWallMs = performance.now() - workerStart;
    recording = false;
    await new Promise((r) => requestAnimationFrame(r));
    const a = baseline,
      b = new Uint8Array(bytes);
    let equal = a.length === b.length;
    for (let i = 0; equal && i < a.length; i++) if (a[i] !== b[i]) equal = false;
    return {
      cpuRate: 4,
      bytes: bytes.byteLength,
      equal,
      workerStartupMs,
      mainThreadEncodeMs,
      workerWallMs,
      frames,
      maxWorkerFrameMs: Math.max(...frames),
    };
  });
  await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  assert(result.equal, "Worker snapshot must preserve all bytes including Unicode");
  assert(result.frames.length > 2, "UI frames must continue during encoding");
  assert(
    result.maxWorkerFrameMs < result.mainThreadEncodeMs,
    "Worker encoding must reduce UI blocking",
  );
  await writeFile(
    resolve(output, "snapshot-encoding-performance.json"),
    JSON.stringify(result, null, 2),
  );
  console.log("SNAPSHOT_ENCODING_PERFORMANCE", JSON.stringify(result));
}
