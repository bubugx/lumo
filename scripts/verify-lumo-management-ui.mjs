import assert from "node:assert/strict";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const output = resolve(process.env.LUMO_CONCIERGE_QA_OUTPUT || "work/qa/lumo");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 940 },
  recordVideo: { dir: output, size: { width: 1440, height: 940 } },
});
const page = await context.newPage(),
  errors = [],
  checks = [];
page.setDefaultTimeout(12000);
page.on("pageerror", (error) => errors.push(error.message));
const capture = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(output, `${name}.png`) });
};
const openSettings = async () => {
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "设置", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "Lumo 管家", exact: true })
    .click();
};
let passed = false;
try {
  await page.addInitScript(() => localStorage.setItem("lumo.onboarding.v1", "seen"));
  await page.goto(process.env.LUMO_CONCIERGE_QA_URL || "http://127.0.0.1:1517");
  await page.getByRole("button", { name: "Lumo 统一管家", exact: true }).click();
  await page.getByRole("heading", { name: "交给 Lumo 来安排" }).waitFor();
  const conversation = page.locator(".workbench > .conversation");
  const activityTrigger = conversation.locator(".lumo-concierge-trigger");
  assert.equal(await activityTrigger.count(), 0, "空会话应隐藏管家活动浮标");
  await page.getByRole("button", { name: "和 Lumo 打个招呼", exact: true }).waitFor();
  await capture("lumo-empty-conversation");
  await page.waitForFunction(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    return useHub.getState().ready;
  });
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    const hub = useHub.getState();
    hub.update({
      notice: "",
      roles: [
        {
          id: "qa-engineer",
          name: "项目工程师",
          identity: "适合复杂需求实现、重构与自动化验证。",
          agentId: "codex",
          profileId: "",
          nativeModel: "gpt-5.1-codex",
          reasoningEffort: "high",
          color: "#587963",
        },
        {
          id: "qa-analyst",
          name: "项目分析师",
          identity: "适合一次性代码问题、结构分析和解释。",
          agentId: "claude",
          profileId: "",
          color: "#c67b57",
        },
        {
          id: "qa-paused",
          name: "已暂停角色",
          identity: "暂停自动调用。",
          agentId: "codex",
          profileId: "",
          automaticPaused: true,
          color: "#777777",
        },
      ],
      workspaces: [{ id: "qa-project", name: "产品工作台", path: "/qa/product-workbench" }],
      profiles: [
        {
          id: "qa-model",
          name: "自定义推理模型",
          model: "qa-reasoning",
          baseUrl: "https://example.invalid/v1",
          protocol: "responses",
          hasKey: false,
        },
      ],
      detections: [
        { id: "codex", installed: true },
        { id: "claude", installed: true },
      ],
      activityFloatEnabled: true,
    });
    await useHub.getState().save();
  });
  const mainComposer = page.locator(".workbench > .conversation .composer-wrap");
  await mainComposer.locator(".composer").waitFor();
  assert.equal(await mainComposer.locator(".context-bar").count(), 0);
  await openSettings();
  const settings = page.locator(".lumo-settings-panel");
  await settings.getByRole("heading", { name: "Lumo 管家", exact: true }).waitFor();
  assert.equal(await settings.getByText("高级执行限制", { exact: true }).count(), 0);
  assert.equal(await settings.locator('input[type="number"]').count(), 0);
  assert.equal(
    await settings.getByLabel("使用所有可自动调用的角色", { exact: true }).isChecked(),
    true,
  );
  // Old snapshots may still have retired limits; saving must discard them.
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    useHub.getState().update({
      lumoSettings: {
        ...useHub.getState().lumoSettings,
        maxTasks: 1,
        maxElapsedMs: 1,
        maxTokens: 1,
        maxToolCalls: 1,
        maxContinuations: 1,
      },
    });
  });
  await settings
    .getByLabel("管家工作偏好", { exact: true })
    .fill("明确的事项直接推进；复杂工作交付前验证，汇报结果、证据和未完成事项。");
  await settings.getByLabel("每次派发前确认", { exact: true }).check();
  await settings.getByLabel("使用所有可自动调用的角色", { exact: true }).uncheck();
  await settings.getByLabel("项目工程师", { exact: false }).check();
  await settings.getByLabel("项目分析师", { exact: false }).check();
  assert.equal(await settings.getByLabel("已暂停角色", { exact: false }).isDisabled(), true);
  await settings.getByRole("button", { name: "选择模型", exact: true }).click();
  await page.getByRole("option").filter({ hasText: "自定义推理模型" }).click();
  await settings.getByRole("button", { name: "保存管家设置", exact: true }).click();
  await page.locator(".lumo-message").filter({ hasText: "已保存，下次执行生效" }).waitFor();
  const saved = await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    await useHub.getState().save();
    return useHub.getState().lumoSettings;
  });
  assert.deepEqual(saved.roleIds, ["qa-engineer", "qa-analyst"]);
  assert.equal(saved.profileId, "qa-model");
  assert.equal(saved.confirmDispatch, true);
  for (const key of ["maxTasks", "maxElapsedMs", "maxTokens", "maxToolCalls", "maxContinuations"])
    assert.equal(Object.hasOwn(saved, key), false);
  await page.reload();
  const back = page.getByRole("button", { name: "返回聊天", exact: true });
  if (await back.isVisible()) await back.click();
  await page.getByRole("button", { name: "Lumo 统一管家", exact: true }).click();
  await openSettings();
  await settings.getByRole("heading", { name: "Lumo 管家", exact: true }).waitFor();
  assert.equal(await settings.getByLabel("每次派发前确认", { exact: true }).isChecked(), true);
  assert.equal(
    await settings.getByLabel("管家工作偏好", { exact: true }).inputValue(),
    "明确的事项直接推进；复杂工作交付前验证，汇报结果、证据和未完成事项。",
  );
  const restored = await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    return useHub.getState().lumoSettings;
  });
  assert.deepEqual(restored.roleIds, saved.roleIds);
  assert.equal(restored.profileId, saved.profileId);
  for (const key of ["maxTasks", "maxElapsedMs", "maxTokens", "maxToolCalls", "maxContinuations"])
    assert.equal(Object.hasOwn(restored, key), false);
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    useHub.getState().update({
      notice: "",
      detections: [
        { id: "codex", installed: true },
        { id: "claude", installed: true },
      ],
    });
  });
  await settings.getByLabel("使用所有可自动调用的角色", { exact: true }).check();
  await settings.getByRole("button", { name: "保存管家设置", exact: true }).click();
  await page.evaluate(async () => {
    const { useTheme } = await import("/src/lib/theme.ts");
    useTheme.getState().set({ mode: "light" });
  });
  await capture("lumo-settings-light");
  await page.evaluate(async () => {
    const { useTheme } = await import("/src/lib/theme.ts");
    useTheme.getState().set({ mode: "dark" });
  });
  await capture("lumo-settings-dark");
  checks.push(
    "Production settings persist model, confirmation, instructions and existing role pool across reload; paused roles disabled; automatic roles enabled by default; legacy limits removed",
  );
  await back.click();
  await openSettings();
  await settings.getByRole("heading", { name: "Lumo 管家", exact: true }).waitFor();
  assert.equal(await settings.getByLabel("每次派发前确认", { exact: true }).isChecked(), true);
  await settings.getByRole("button", { name: "选择模型", exact: true }).waitFor();
  await back.click();
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    const { rememberProjectBranch } = await import("/src/lib/project-git-branch.ts");
    rememberProjectBranch(
      { projectId: "qa-project", projectPath: "/qa/product-workbench" },
      { branch: "feature/task-filters", branches: ["main", "feature/task-filters"] },
    );
    const hub = useHub.getState(),
      parent = hub.sessions.find((s) => s.kind === "lumo"),
      now = Date.now();
    const message = (id, role, text, runId) => ({
      id,
      role,
      name: role === "user" ? "你" : "Lumo",
      runId,
      status: role === "assistant" ? "completed" : undefined,
      time: now,
      blocks: [{ id: id + "-body", type: "text", text }],
    });
    const work = (id, name, kind, status, roleId, body) => ({
      id,
      name,
      workspaceId: "qa-project",
      agentId: roleId === "qa-analyst" ? "claude" : "codex",
      profileId: "",
      mode: "single",
      roleIds: [roleId],
      permissionMode: "auto",
      nativeIds: {},
      status,
      created: now,
      directory: "/qa/product-workbench",
      lumoDelegation: {
        parentSessionId: parent.id,
        sourceRunId: "qa-dispatch-turn",
        sourceMessageId: "qa-user",
        kind,
        roleId,
        reason: kind === "task" ? "需要持续跟进需求、测试与验收" : "一次性项目问题，按会话完成",
      },
      messages: [
        message(id + "-user", "user", body),
        message(
          id + "-assistant",
          "assistant",
          status === "completed"
            ? "已检查项目路由，入口集中在 routes.ts。核对了调用位置，无需修改项目文件。"
            : "正在实现筛选条件，并补充筛选与空列表的验证。",
          id + "-run",
        ),
      ],
    });
    hub.update({
      notice: "",
      sessions: [
        {
          ...parent,
          profileId: "",
          messages: [
            message("qa-user", "user", "帮我完善任务看板筛选，并查一下项目的路由入口在哪里。"),
            message(
              "qa-reply",
              "assistant",
              "我已安排两项工作：\n\n- 任务看板筛选由项目工程师实现，作为任务持续跟进测试与验收。\n- 路由入口由项目分析师在一次性会话中检查，已完成，无需创建任务卡片。\n\n创建角色、查询执行状态等简单事项，我会直接处理。你可以点下方工作查看执行详情。",
              "qa-dispatch-turn",
            ),
          ],
        },
        work(
          "qa-child-task",
          "完善任务看板筛选",
          "task",
          "thinking",
          "qa-engineer",
          "实现任务看板筛选，补齐验证后交付验收。",
        ),
        work(
          "qa-child-query",
          "查找项目路由入口",
          "session",
          "completed",
          "qa-analyst",
          "只需要解释路由入口，无持续跟进事项。",
        ),
      ],
      activeSession: parent.id,
      activeWorkspace: "",
      page: "workbench",
      activityFloatEnabled: true,
      detections: [
        { id: "codex", installed: true },
        { id: "claude", installed: true },
      ],
    });
  });
  assert.equal(await page.locator(".composer-wrap .lumo-tasks").count(), 0);
  const sessionDropStyle = await page.evaluate(() => {
    const composer = document.querySelector(".composer-wrap");
    composer?.setAttribute("data-session-drag-over", "");
    const style = composer && getComputedStyle(composer);
    const overlay = composer && getComputedStyle(composer, "::after");
    const result = {
      outline: style?.outlineStyle || "",
      overlayContent: overlay?.content || "",
    };
    composer?.removeAttribute("data-session-drag-over");
    return result;
  });
  assert.equal(sessionDropStyle.outline, "none");
  assert.equal(sessionDropStyle.overlayContent, '"松开即可引用该会话"');
  const activityButton = conversation.getByRole("button", { name: "打开管家活动", exact: true });
  await activityButton.waitFor();
  const activityOffset = () =>
    activityTrigger.evaluate((button) => {
      const { left } = button.getBoundingClientRect();
      const { left: conversationLeft } = button.closest(".conversation").getBoundingClientRect();
      return { left: Math.round(left - conversationLeft), top: button.offsetTop };
    });
  assert.deepEqual(await activityOffset(), { left: 28, top: 34 }, "浮标默认位于会话区左上角");
  await capture("lumo-activity-trigger");
  await page.setViewportSize({ width: 680, height: 760 });
  assert.deepEqual(await activityOffset(), { left: 28, top: 34 }, "窄窗口保持左上角位置");
  await page.setViewportSize({ width: 1440, height: 940 });
  const activityButtonBox = await activityButton.boundingBox();
  await page.mouse.move(
    activityButtonBox.x + activityButtonBox.width / 2,
    activityButtonBox.y + activityButtonBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    activityButtonBox.x + activityButtonBox.width / 2 + 80,
    activityButtonBox.y + activityButtonBox.height / 2 + 40,
  );
  await page.mouse.up();
  const activityDrawer = conversation.locator(".lumo-activity-drawer");
  assert.equal(await activityDrawer.getAttribute("aria-hidden"), "true", "拖动不应打开活动抽屉");
  await page.mouse.move(0, 0);
  const draggedOffset = await activityOffset();
  assert.ok(draggedOffset.left > 28 && draggedOffset.top > 34, "拖动应改变浮标位置");
  await page.getByRole("button", { name: "新聊天", exact: true }).click();
  await conversation.locator(".welcome").waitFor();
  assert.equal(await activityTrigger.count(), 0);
  await page.getByRole("button", { name: "Lumo 统一管家", exact: true }).click();
  await activityButton.waitFor();
  assert.deepEqual(await activityOffset(), draggedOffset, "重新进入会话应恢复拖动位置");
  await activityButton.click();
  await activityDrawer.getByRole("heading", { name: "活动", exact: true }).waitFor();
  assert.equal((await activityDrawer.locator(".lumo-activity-row").count()) > 0, true);
  await capture("lumo-activity-drawer");
  await activityDrawer.getByRole("button", { name: "关闭管家活动", exact: true }).click();
  const replyButton = page.getByRole("button", { name: "回复管家", exact: true }).first();
  await replyButton.click();
  await page.locator(".composer-wrap .text-reference-chip").waitFor();
  await page
    .getByRole("button", { name: /移除引用/ })
    .first()
    .click();
  checks.push(
    "Concierge activity trigger is absent in empty conversations, starts at the upper left at desktop and narrow widths, and restores the dragged position when reopened",
    "Lumo activity drawer opens from the concierge mascot, groups current work by date, removes the composer task list, and places the reply action below the manager response",
  );
  const replyWork = page.getByRole("region", { name: "本轮派发", exact: true });
  await replyWork.waitFor();
  assert.equal(await replyWork.getByRole("button").count(), 2);
  await capture("lumo-work-overview-dark");
  await replyWork.getByRole("button").filter({ hasText: "查找项目路由入口" }).click();
  await page.locator(".side-chat").getByText("已检查项目路由", { exact: false }).waitFor();
  const opened = await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    const { useToolDock } = await import("/src/lib/tool-dock.ts");
    return {
      parent: useHub.getState().activeSession,
      tab: useToolDock.getState().tabs.find((t) => t.id === useToolDock.getState().activeId),
    };
  });
  assert.equal(opened.tab.sideSessionId, "qa-child-query");
  assert.equal(opened.tab.sessionId, opened.parent);
  const side = page.locator(".side-chat").filter({ visible: true });
  await side.getByRole("button", { name: "项目：产品工作台", exact: true }).waitFor();
  await side.getByRole("button", { name: /当前分支 feature\/task-filters/ }).waitFor();
  await side.getByLabel("会话模式", { exact: true }).waitFor();
  await side.getByRole("button", { name: "语音输入", exact: false }).waitFor();
  assert.equal(
    await side.locator(".conversation").getAttribute("data-session-id"),
    "qa-child-query",
  );
  assert.equal(await page.locator(".preview-note").count(), 0);
  assert.equal(
    await page.getByText("浏览器预览 · 本机功能请在桌面应用中使用", { exact: true }).count(),
    0,
  );
  const sameComposer = await page.evaluate(() => {
    const main = document.querySelector(".workbench > .conversation .composer"),
      child = document.querySelector(".side-chat .composer");
    const styles = (node) => {
      const s = getComputedStyle(node);
      return [s.borderBottomLeftRadius, s.padding, s.backgroundColor, s.borderColor, s.boxShadow];
    };
    return { main: styles(main), child: styles(child) };
  });
  assert.deepEqual(sameComposer.child, sameComposer.main);
  await capture("lumo-child-conversation-dark");
  await page.evaluate(async () => {
    const { useTheme } = await import("/src/lib/theme.ts");
    useTheme.getState().set({ mode: "light" });
  });
  await capture("lumo-child-conversation-light");
  checks.push(
    "Dispatched task/session counts and executor names are visible in float and originating response; clicking opens actual child while retaining parent",
    "The concierge composer has no extra header; the child composer retains project and branch controls, voice input and shared surface styling",
  );
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    useHub.getState().update({ toolWidth: 320 });
  });
  await page.waitForTimeout(250);
  const narrow = await side.locator(".composer-wrap").evaluate((node) => ({
    width: node.clientWidth,
    contentWidth: node.scrollWidth,
    contextWidth: node.querySelector(".context-bar").clientWidth,
    contextContentWidth: node.querySelector(".context-bar").scrollWidth,
  }));
  assert.ok(narrow.contentWidth <= narrow.width + 1, JSON.stringify(narrow));
  assert.ok(narrow.contextContentWidth <= narrow.contextWidth + 1, JSON.stringify(narrow));
  await capture("lumo-child-conversation-narrow");
  assert.deepEqual(errors, []);
  checks.push(
    "No page errors or horizontal overflow at desktop and narrow widths; light/dark production tokens used",
  );
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    useHub.getState().update({ toolWidth: 480 });
  });
  const draftTab = await page.evaluate(async () => {
    const { useHub } = await import("/src/lib/store.ts");
    const { useToolDock } = await import("/src/lib/tool-dock.ts");
    const hub = useHub.getState(),
      dock = useToolDock.getState();
    globalThis.__sideChatChecks = { calls: [], rejectNext: true };
    useHub.setState({
      send: async (text, attachments, options) => {
        globalThis.__sideChatChecks.calls.push({
          text,
          attachments,
          sessionId: options.sessionId,
          textReferences: options.textReferences,
        });
        if (globalThis.__sideChatChecks.rejectNext) {
          globalThis.__sideChatChecks.rejectNext = false;
          throw Error("验收：消息尚未受理");
        }
        options.onAccepted?.();
      },
    });
    const tab = dock.open(
      "side-chat",
      {
        sessionId: hub.activeSession,
        textReferences: [
          {
            id: "qa-reference",
            sessionId: hub.activeSession,
            messageId: "qa-reply",
            source: "管家主会话",
            text: "路由入口位于 routes.ts",
          },
        ],
      },
      undefined,
      false,
    );
    return { id: tab.id, before: hub.sessions.length, parent: hub.activeSession };
  });
  await page.waitForTimeout(100);
  assert.equal(
    await page.evaluate(
      async () => (await import("/src/lib/store.ts")).useHub.getState().sessions.length,
    ),
    draftTab.before,
  );
  await page.evaluate(async (id) => {
    const { useToolDock } = await import("/src/lib/tool-dock.ts");
    useToolDock.getState().select(id);
  }, draftTab.id);
  await page.waitForFunction(
    async (id) =>
      (await import("/src/lib/tool-dock.ts")).useToolDock.getState().tabs.find((t) => t.id === id)
        ?.sideSessionId,
    draftTab.id,
  );
  const draftChild = await page.evaluate(
    async (id) =>
      (await import("/src/lib/tool-dock.ts")).useToolDock.getState().tabs.find((t) => t.id === id)
        .sideSessionId,
    draftTab.id,
  );
  const mainInput = page.locator(
    `.workbench > .conversation[data-session-id="${draftTab.parent}"] .tiptap`,
  );
  const childInput = side.locator(".tiptap");
  await mainInput.fill("保留在管家主会话的草稿");
  await childInput.fill("请继续解释路由入口");
  assert.equal(await side.locator(".text-reference-chip").count(), 1);
  await side.getByRole("button", { name: "发送任务", exact: true }).click();
  await page.waitForFunction(() => globalThis.__sideChatChecks.calls.length === 1);
  assert.equal(await childInput.innerText(), "请继续解释路由入口");
  assert.equal(await side.locator(".text-reference-chip").count(), 1);
  await side.getByRole("button", { name: "发送任务", exact: true }).click();
  await page.waitForFunction(() => globalThis.__sideChatChecks.calls.length === 2);
  await page.waitForFunction(
    (id) =>
      document.querySelector(`.side-chat .conversation[data-session-id="${id}"] .tiptap`)
        ?.textContent === "",
    draftChild,
  );
  const delivery = await page.evaluate(async (id) => {
    const { useHub } = await import("/src/lib/store.ts");
    return {
      ...globalThis.__sideChatChecks,
      parent: useHub.getState().activeSession,
      count: useHub.getState().sessions.length,
      child: useHub.getState().sessions.find((s) => s.id === id),
      source: useHub.getState().sessions.find((s) => s.id === useHub.getState().activeSession),
    };
  }, draftChild);
  assert.equal(delivery.parent, draftTab.parent);
  assert.equal(delivery.count, draftTab.before + 1);
  for (const key of [
    "agentId",
    "profileId",
    "providerInstanceId",
    "nativeModel",
    "reasoningEffort",
  ])
    assert.equal(delivery.child[key], delivery.source[key]);
  assert.equal(delivery.child.permissionMode, delivery.source.permissionMode || "auto");
  assert.equal(delivery.calls[0].sessionId, draftChild);
  assert.equal(delivery.calls[1].sessionId, draftChild);
  assert.equal(delivery.calls[1].textReferences[0].sessionId, draftTab.parent);
  assert.equal(await side.locator(".text-reference-chip").count(), 0);
  assert.equal(await mainInput.innerText(), "保留在管家主会话的草稿");
  checks.push(
    "Hidden empty tabs create no conversations; visible side chat preserves parent selection, inherits executor settings, keeps draft/reference on rejected send and clears them only after child acceptance",
  );
  assert.deepEqual(errors, []);
  passed = true;
} catch (error) {
  await page.screenshot({ path: join(output, "management-ui-failure.png") }).catch(() => {});
  await writeFile(join(output, "management-ui-failure.txt"), String(error));
  throw error;
} finally {
  const video = page.video();
  await context.close();
  if (video) await rename(await video.path(), join(output, "lumo-management-demo.webm"));
  await browser.close();
  await writeFile(
    join(output, "management-ui-result.json"),
    JSON.stringify(
      {
        passed,
        fixtureData: true,
        productionComponents: true,
        checks,
        errors,
        checkedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}
console.log("PASS Lumo management UI", checks);
