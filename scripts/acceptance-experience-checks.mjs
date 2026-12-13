import assert from "node:assert/strict";
import { resolve } from "node:path";
export async function verifyExperience(page, pass, screenshot, png) {
  await page.setViewportSize({ width: 1560, height: 1000 });
  await page.evaluate(() => {
    const h = window.__qa.hub.getState(),
      qa = h.sessions.find((s) => s.id === "qa");
    const sessions = [
      {
        ...qa,
        status: "thinking",
        workspaceId: "a",
        runId: "busy-run",
        pluginContexts: [],
        messages: [],
      },
      ...["b1", "b2"].map((id, i) => ({
        ...qa,
        id,
        name: "归档 " + id,
        workspaceId: "b",
        archivedAt: 10 + i,
        status: "completed",
        messages: [],
        pluginContexts: [],
      })),
      {
        ...qa,
        id: "b-running",
        name: "B 正在运行",
        workspaceId: "b",
        status: "thinking",
        messages: [],
        pluginContexts: [],
      },
    ];
    h.update({
      page: "workbench",
      tool: null,
      pluginId: "",
      pluginSurface: "",
      toolWidth: 600,
      activeSession: "qa",
      activeWorkspace: "a",
      sessions,
      workspaces: [
        { id: "a", name: "普通项目", path: "/qa/a" },
        { id: "b", name: "执行项目", path: "/qa/b" },
        { id: "p", name: "固定项目", path: "/qa/p", pinnedAt: 1 },
      ],
    });
  });
  await page.waitForFunction(() => document.querySelectorAll(".project-group").length === 3);
  assert.equal(await page.getByRole("region", { name: "正在执行的会话" }).count(), 0);
  assert.deepEqual(await page.locator(".project-heading span").allTextContents(), [
    "固定项目",
    "普通项目",
    "执行项目",
  ]); // Both A and B execute; retain stable order.
  await page.evaluate(() => {
    const h = window.__qa.hub.getState();
    h.update({
      sessions: h.sessions.map((s) => (s.id === "qa" ? { ...s, status: "completed" } : s)),
    });
  });
  await page.waitForFunction(
    () => document.querySelectorAll(".project-heading span")[1]?.textContent === "执行项目",
  );
  assert.equal(await page.locator('.chat-open[title="B 正在运行"]').count(), 1);
  assert.equal(await page.locator(".project-manage").count(), 0);
  await page.getByRole("button", { name: "执行项目", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "在文件夹中打开", exact: true }).click();
  await page.waitForFunction(() =>
    window.__calls.some(
      (c) => c.command === "open_project" && c.args.target === "folder" && c.args.path === "/qa/b",
    ),
  );
  await page.getByRole("button", { name: "执行项目", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "固定项目到顶部", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector(".project-heading span")?.textContent === "执行项目",
  );
  await page.getByRole("button", { name: "执行项目", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "查看项目归档会话", exact: true }).click();
  await page.getByRole("heading", { name: "归档会话", exact: true }).waitFor();
  assert.equal(await page.locator(".archive-session").count(), 2);
  const search = page.getByRole("textbox", { name: "搜索归档会话", exact: true });
  await search.focus();
  const searchStyle = await search.evaluate((el) => ({
    border: getComputedStyle(el).borderWidth,
    shadow: getComputedStyle(el).boxShadow,
    outline: getComputedStyle(el).outlineStyle,
    height: el.closest(".archive-search").getBoundingClientRect().height,
  }));
  assert.equal(searchStyle.border, "0px");
  assert.equal(searchStyle.shadow, "none");
  assert.equal(searchStyle.outline, "none");
  assert.ok(
    Math.abs(
      searchStyle.height -
        (await page.getByRole("combobox", { name: "筛选归档项目", exact: true }).boundingBox())
          .height,
    ) <= 1,
  );
  await page.screenshot({ path: resolve(screenshot, "14-archive-search.png") });
  await page.getByRole("checkbox", { name: "全选当前归档列表" }).check();
  await page.getByRole("button", { name: "恢复所选", exact: true }).click();
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions.filter((s) => s.archivedAt).length === 0,
  );
  pass("项目整体按固定/执行排序且不重复会话；右键固定、打开文件夹和跳转项目归档；批量恢复");
  await page.evaluate(() => {
    const h = window.__qa.hub.getState();
    h.update({
      sessions: h.sessions.map((s) => (["b1", "b2"].includes(s.id) ? { ...s, archivedAt: 15 } : s)),
    });
  });
  await page.getByRole("checkbox", { name: "全选当前归档列表" }).check();
  await page.getByRole("button", { name: "删除所选", exact: true }).click();
  await page.getByRole("button", { name: "永久删除 2 个会话", exact: true }).click();
  await page.waitForFunction(
    () => !window.__qa.hub.getState().sessions.some((s) => s.id === "b1" || s.id === "b2"),
  );
  pass("归档会话批量删除先确认，实际移除所选记录");
  await page.evaluate(() => {
    const h = window.__qa.hub.getState();
    h.update({
      page: "workbench",
      archiveWorkspaceId: undefined,
      sessions: h.sessions.map((s) =>
        s.id === "qa" ? { ...s, status: "thinking", runId: "busy-run", agentId: "codex" } : s,
      ),
    });
  });
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Claude Code", exact: true }).click();
  await page.waitForFunction(
    () => window.__qa.hub.getState().sessions.find((s) => s.id === "qa").agentId === "claude",
  );
  await page.getByRole("combobox", { name: "选择 Agent", exact: true }).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  const choose = page.getByRole("button", { name: "选择模型", exact: true });
  await choose.click();
  await page.getByRole("option", { name: "模型 A", exact: true }).click();
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().sessions.find((s) => s.id === "qa").nativeModel,
    ),
    "model-a",
  );
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().sessions.find((s) => s.id === "qa").status,
    ),
    "thinking",
  );
  await page.getByRole("button", { name: "项目：普通项目", exact: true }).click();
  assert.equal(
    await page.getByRole("button", { name: "更换项目…", exact: true }).isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "在 VS Code 中打开", exact: true }).click();
  await page.waitForFunction(() =>
    window.__calls.some((c) => c.command === "open_project" && c.args.target === "vscode"),
  );
  assert.equal(
    await page.evaluate(() => window.__calls.filter((c) => c.command === "stop_agent").length),
    0,
  );
  pass("执行中切换 Agent/原生模型并保留当前运行；项目菜单可打开 IDE，更换关联保持禁用");
  await page.locator(".composer .tiptap").evaluate((el, png) => {
    const dt = new DataTransfer();
    for (let i = 0; i < 12; i++)
      dt.items.add(
        new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], `image-${i}.png`, {
          type: "image/png",
        }),
      );
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  }, png);
  await page.waitForFunction(
    () => document.querySelectorAll(".composer-attachments img").length === 12,
  );
  assert.equal(await page.locator(".composer-attachments .attachment-image > span").count(), 0);
  const row = await page.locator(".composer-attachments").evaluate((el) => ({
    nowrap: getComputedStyle(el).flexWrap,
    scrollbar: getComputedStyle(el).scrollbarWidth,
    overflow: el.scrollWidth > el.clientWidth,
    heights: [...el.children].map((c) => c.getBoundingClientRect().top),
  }));
  assert.equal(row.nowrap, "nowrap");
  assert.equal(row.scrollbar, "none");
  assert.equal(row.overflow, true);
  assert.equal(new Set(row.heights).size, 1);
  await page.screenshot({ path: resolve(screenshot, "11-composer-attachments.png") });
  pass("多张图片仅显示缩略图，所有附件单行横向滚动且无滚动条");
  await page.evaluate(() => {
    const h = window.__qa.hub.getState();
    h.update({
      page: "schedules",
      resources: [
        {
          id: "knowledge",
          name: "验收知识库",
          kind: "knowledge",
          path: "/qa/a/knowledge.md",
          enabled: false,
          content: "知识正文",
        },
        {
          id: "skill",
          name: "design-skill",
          kind: "skill",
          path: "/qa/a/SKILL.md",
          enabled: false,
          content: "查看预览",
        },
      ],
    });
  });
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await page.getByRole("textbox", { name: "任务名称", exact: true }).fill("富文本计划验收");
  await page.getByRole("button", { name: "选择模型", exact: true }).click();
  await page.getByRole("option", { name: "模型 A", exact: true }).click();
  await page.getByRole("combobox", { name: "选择思考深度", exact: true }).click();
  await page.getByRole("option", { name: "高", exact: true }).click();
  await page.getByRole("combobox", { name: "定时任务项目", exact: true }).click();
  await page.getByRole("option", { name: "普通项目", exact: true }).click();
  const prompt = page.getByRole("textbox", { name: "定时任务指令", exact: true });
  await prompt.click();
  await page.keyboard.insertText("@验收");
  await page.getByRole("option", { name: "验收知识库", exact: false }).click();
  await page.keyboard.insertText(" 请检查 /design");
  await page.getByRole("option", { name: "design-skill", exact: false }).click();
  await page.getByRole("button", { name: "执行时间", exact: true }).click();
  await page.getByRole("combobox", { name: "执行时间小时", exact: true }).click();
  await page.getByRole("option", { name: "10", exact: true }).click();
  await page.getByRole("combobox", { name: "执行时间分钟", exact: true }).click();
  await page.getByRole("option", { name: "30", exact: true }).click();
  await page.getByRole("button", { name: "确定", exact: true }).click();
  const frequency = await page
    .getByRole("combobox", { name: "重复频率", exact: true })
    .boundingBox();
  const time = await page.getByRole("button", { name: "执行时间", exact: true }).boundingBox();
  assert.ok(Math.abs(frequency.height - time.height) <= 1);
  await page.screenshot({ path: resolve(screenshot, "12-schedule-editor.png") });
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await page.waitForFunction(() =>
    window.__qa.hub.getState().schedules?.some((t) => t.name === "富文本计划验收"),
  );
  const plan = await page.evaluate(() =>
    window.__qa.hub.getState().schedules.find((t) => t.name === "富文本计划验收"),
  );
  assert.deepEqual(plan.mentionIds.sort(), ["resource:knowledge", "resource:skill"]);
  assert.equal(plan.time, "10:30");
  assert.ok(plan.commands.some((c) => c.name === "goal"));
  assert.equal(plan.nativeModel, "model-a");
  assert.equal(plan.reasoningEffort, "high");
  pass("定时任务使用统一尺寸的时分选择器和富文本，@知识库、/Skill 引用随计划保存");
  await page.evaluate(() => {
    window.__qa.hub.getState().update({ page: "settings", archiveWorkspaceId: undefined });
  });
  await page.getByRole("button", { name: "团队角色", exact: true }).click();
  await page.getByRole("button", { name: "添加角色", exact: true }).click();
  await page.getByRole("dialog").getByRole("textbox").first().fill("原生模型角色");
  await choose.click();
  await page.getByRole("textbox", { name: "搜索模型", exact: true }).waitFor();
  const dialogBody = page.getByRole("dialog", { name: "创建一个团队角色", exact: true });
  await dialogBody.locator(".modal-body").click({ position: { x: 15, y: 80 } });
  await page.getByRole("textbox", { name: "搜索模型", exact: true }).waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("dialog").count(), 1);
  await choose.click();
  await page.getByRole("option", { name: "模型 A", exact: true }).click();
  const modelControl = await choose.boundingBox(),
    effortControl = await page
      .getByRole("combobox", { name: "选择思考深度", exact: true })
      .boundingBox();
  assert.ok(Math.abs(modelControl.y - effortControl.y) < 1);
  await page.getByRole("combobox", { name: "选择思考深度", exact: true }).click();
  await page.getByRole("option", { name: "低", exact: true }).click();
  await page.screenshot({ path: resolve(screenshot, "15-role-model-controls.png") });
  await page.getByRole("dialog").getByRole("textbox").last().fill("负责设计与复核");
  await page.getByRole("button", { name: "保存角色", exact: true }).click();
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().roles.find((r) => r.name === "原生模型角色").nativeModel,
    ),
    "model-a",
  );
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().roles.find((r) => r.name === "原生模型角色").reasoningEffort,
    ),
    "low",
  );
  pass("角色配置可发现并选择 Agent 账号下的具体原生模型");
  await page.getByRole("button", { name: "知识库", exact: true }).click();
  for (const label of ["搜索知识库", "试搜知识库"]) {
    const input = page.getByRole(label === "搜索知识库" ? "searchbox" : "textbox", {
      name: label,
      exact: true,
    });
    await input.focus();
    const style = await input.evaluate((el) => ({
      border: getComputedStyle(el).borderWidth,
      shadow: getComputedStyle(el).boxShadow,
      outline: getComputedStyle(el).outlineStyle,
      appearance: getComputedStyle(el).appearance,
    }));
    assert.equal(style.border, "0px");
    assert.equal(style.shadow, "none");
    assert.equal(style.outline, "none");
    assert.equal(style.appearance, "none");
  }
  await page.screenshot({ path: resolve(screenshot, "16-knowledge-inputs.png") });
  pass("知识库列表搜索和试搜输入统一单层边框，聚焦无额外边框、阴影或原生外观");
  await page.evaluate(() => {
    localStorage.setItem(
      "lumo.browser-history",
      JSON.stringify(
        Array.from({ length: 12 }, (_, i) => ({
          title: `最近网站 ${i}`,
          url: `https://site${i}.example`,
          visitedAt: Date.now() - i,
        })),
      ),
    );
    window.__qa.hub
      .getState()
      .update({ page: "workbench", tool: "browser", pluginId: "", pluginSurface: "" });
  });
  await page.evaluate(async () => {
    await window.__qa.hub.getState().save();
  });
  await page.reload();
  await page.waitForFunction(() => window.__qa?.hub.getState().ready);
  await page.evaluate(() => {
    window.__qa.hub.getState().update({ tool: "browser", pluginId: "", pluginSurface: "" });
  });
  await page.getByRole("button", { name: "展开其余 7 个网站", exact: true }).click();
  const recent = await page.locator(".browser-recent-list").evaluate((el) => ({
    bottom: el.getBoundingClientRect().bottom,
    height: el.clientHeight,
    containerBottom: el.closest(".browser-surface").getBoundingClientRect().bottom,
  }));
  assert.ok(recent.height > 280);
  assert.ok(recent.containerBottom - recent.bottom < 90);
  await page.screenshot({ path: resolve(screenshot, "13-browser-fill.png") });
  pass("最近网页展开后滚动区域填满剩余工具窗口高度");
  await page.evaluate(() => {
    const h = window.__qa.hub.getState(),
      role = h.roles.find((r) => r.name === "原生模型角色"),
      session = h.sessions.find((s) => s.id === "qa");
    h.update({
      tool: "team",
      sessions: h.sessions.map((s) =>
        s.id !== "qa"
          ? s
          : {
              ...session,
              mode: "team",
              roleIds: [role.id],
              status: "completed",
              teamRun: {
                id: "review-run",
                coordinatorId: role.id,
                userMessageId: "u",
                status: "complete",
                tasks: [
                  {
                    id: "review-task",
                    roleId: role.id,
                    title: "设计复核",
                    instruction: "检查设计",
                    status: "completed",
                    phase: "review",
                    access: "read",
                    paths: [],
                    dependsOn: [],
                  },
                ],
                review: { verdict: "pass", snapshot: "qa-snapshot", evidence: ["历史复核保留"] },
              },
            },
      ),
    });
  });
  await page.getByRole("region", { name: "协作工作流", exact: true }).waitFor();
  assert.equal(await page.locator(".workflow-review").count(), 0);
  assert.equal(
    await page.evaluate(
      () => window.__qa.hub.getState().sessions.find((s) => s.id === "qa").teamRun.review.snapshot,
    ),
    "qa-snapshot",
  );
  await page.screenshot({ path: resolve(screenshot, "17-workflow-without-evidence-banner.png") });
  pass("协作工作流顶部不再展示复核证据，既存复核快照数据保留");
}
