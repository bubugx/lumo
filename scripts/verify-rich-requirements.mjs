import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
export async function verifyRichRequirements({ page, rpc, mcp, screens, pass }) {
  await page.evaluate(() => {
    window.__qa.hub.getState().update({
      page: "plugin",
      pluginSurface: "sidebar",
      pluginId: "lumo.requirements",
      tool: null,
    });
  });
  const f = page.locator('iframe[title="需求空间"]:visible').contentFrame();
  await f.getByRole("heading", { name: "需求空间", exact: true }).waitFor();
  // Focus ownership: the search shell owns its single border, and tags hug their text.
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    const search = f.getByRole("textbox", { name: "搜索需求", exact: true });
    await search.focus();
    const style = await search.evaluate((e) => {
      const s = getComputedStyle(e),
        p = getComputedStyle(e.parentElement);
      return {
        border: s.borderWidth,
        outline: s.outlineStyle,
        shadow: s.boxShadow,
        shell: p.borderWidth,
      };
    });
    assert.deepEqual(style, { border: "0px", outline: "none", shadow: "none", shell: "1px" });
    if (await f.locator(".list-label").count())
      assert.equal(
        await f.locator(".list-label").evaluate((e) => getComputedStyle(e).borderBottomWidth),
        "0px",
      );
    const tag = f.locator(".req-table-row > .status").first();
    if (await tag.count()) {
      const size = await tag.evaluate((e) => {
        const r = document.createRange();
        r.selectNodeContents(e);
        return { tag: e.getBoundingClientRect().width, text: r.getBoundingClientRect().width };
      });
      assert.ok(size.tag <= size.text + 30, JSON.stringify(size));
    }
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  pass("搜索框仅外层聚焦边框、无标题列表重复分隔线、状态标签随内容收缩");
  const empty = await mcp("create", {
    title: "空正文对齐验收",
    sessionIds: [],
    projectIds: [],
    commandId: randomUUID(),
  });
  await f.getByRole("button", { name: /空正文对齐验收/ }).click();
  await f.locator(".document-empty").waitFor();
  const emptyAlign = await f.locator(".detail").evaluate((e) => ({
    title: e.querySelector(".document-heading h1").getBoundingClientRect().x,
    page: e.querySelector(".document-page").getBoundingClientRect().x,
    body: e.querySelector(".lde-prose").getBoundingClientRect().x,
    empty: e.querySelector(".document-empty").getBoundingClientRect().x,
  }));
  assert.ok(
    Math.abs(emptyAlign.title - emptyAlign.page) < 1 &&
      Math.abs(emptyAlign.body - emptyAlign.empty) < 1 &&
      Math.abs(emptyAlign.body - emptyAlign.title - 32) < 1,
    JSON.stringify(emptyAlign),
  );
  await page.screenshot({ path: resolve(screens, "requirements-empty-alignment.png") });
  await f.getByRole("button", { name: "返回需求列表" }).click();
  pass("需求标题对齐编辑器整体左边缘，正文和空正文提示共用独立内容边距");
  let d = await mcp("create", {
    title: "迭代计划与角色协作",
    text: "请评审登录需求。",
    sessionIds: [],
    projectIds: ["p"],
    commandId: randomUUID(),
  });
  await f.getByRole("button", { name: /迭代计划与角色协作/ }).click();
  await f.getByRole("heading", { name: "迭代计划与角色协作", exact: true }).waitFor();
  assert.equal(await f.locator(".detail-nav").count(), 1);
  assert.equal(await f.getByRole("button", { name: "交给 Agent" }).count(), 0);
  await f.getByRole("button", { name: "编辑", exact: true }).click();
  await f.locator(".title-input").waitFor();
  await f.locator(".lde-toolbar").waitFor();
  for (const selector of [".title-input", ".lde-prose"]) {
    const field = f.locator(selector);
    await field.focus();
    const style = await field.evaluate((e) => {
      const s = getComputedStyle(e);
      return { border: s.borderWidth, shadow: s.boxShadow, outline: s.outlineStyle };
    });
    assert.deepEqual(style, { border: "0px", shadow: "none", outline: "none" }, selector);
  }
  const boxes = await f.locator(".detail").evaluate((root) => {
    const rect = (q) => {
      const node = root.querySelector(q);
      if (!node) throw Error("Missing " + q);
      const r = node.getBoundingClientRect();
      return { x: r.x, right: r.right, width: r.width };
    };
    return {
      heading: rect(".document-heading"),
      toolbar: rect(".lde-toolbar"),
      title: rect(".title-input"),
      prose: rect(".tiptap"),
      status: rect(".header-metadata"),
      actions: rect(".header-actions"),
    };
  });
  assert.ok(
    Math.abs(boxes.heading.x - boxes.toolbar.x) < 2 &&
      Math.abs(boxes.heading.right - boxes.toolbar.right) < 2,
    JSON.stringify(boxes),
  );
  assert.ok(
    Math.abs(boxes.title.x - boxes.toolbar.x) < 2 &&
      Math.abs(boxes.prose.x - boxes.toolbar.x - 32) < 2,
    JSON.stringify(boxes),
  );
  assert.ok(boxes.status.right < boxes.actions.x, JSON.stringify(boxes));
  const fill = await f.locator(".document-scroll").evaluate((e) => ({
    available:
      e.clientWidth -
      parseFloat(getComputedStyle(e).paddingLeft) -
      parseFloat(getComputedStyle(e).paddingRight),
    page: e.querySelector(".document-page").getBoundingClientRect().width,
  }));
  assert.ok(Math.abs(fill.available - fill.page) < 2, JSON.stringify(fill));
  await f.getByRole("button", { name: "AI 辅助", exact: true }).click();
  await f.getByRole("complementary", { name: "文档 AI 对话" }).waitFor();
  const aiLayout = await f.locator(".detail").evaluate((detail) => {
    const r = (e) => {
      const b = e.getBoundingClientRect();
      return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, height: b.height };
    };
    return {
      detail: r(detail),
      dock: r(detail.querySelector(".lde-ai-dock")),
      header: r(detail.querySelector(".detail-nav")),
      aiHeader: r(detail.querySelector(".lde-ai-chat>header")),
      discussion: r(detail.querySelector(".discussion-panel")),
    };
  });
  assert.ok(Math.abs(aiLayout.detail.height - aiLayout.dock.height) < 2);
  assert.ok(Math.abs(aiLayout.header.bottom - aiLayout.aiHeader.bottom) < 2);
  assert.ok(aiLayout.discussion.right <= aiLayout.dock.x + 1);
  await page.screenshot({ path: resolve(screens, "requirements-ai-workspace-dock.png") });
  await f.getByRole("button", { name: "关闭 AI 辅助" }).click();
  await f.getByRole("button", { name: "阅读", exact: true }).click();
  const splitter = f.getByRole("separator", { name: "调整需求右侧栏宽度" });
  const startWidth = await f
    .locator(".discussion-panel")
    .evaluate((e) => e.getBoundingClientRect().width);
  const handle = await splitter.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 80);
  await page.mouse.down();
  await page.mouse.move(handle.x - 80, handle.y + 80, { steps: 8 });
  await page.mouse.up();
  const endWidth = await f
    .locator(".discussion-panel")
    .evaluate((e) => e.getBoundingClientRect().width);
  assert.ok(endWidth > startWidth + 50, JSON.stringify({ startWidth, endWidth }));
  await splitter.focus();
  await page.keyboard.press("Home");
  assert.equal(await splitter.getAttribute("aria-valuenow"), "280");
  pass("标题与编辑器同宽同左边、正文对齐、header状态与右侧操作分开，侧栏鼠标拖动及键盘调宽");
  await f.getByRole("button", { name: "需求属性与排期", exact: true }).click();
  await f.getByRole("textbox", { name: "需求分组标签" }).fill("当前迭代，用户体验");
  await f.getByLabel("计划开始日期").fill("2026-11-14");
  await f.getByLabel("计划结束日期").fill("2026-11-21");
  await f.getByRole("button", { name: "产品经理", exact: true }).click();
  await f.getByRole("button", { name: "保存属性" }).click();
  await f.getByRole("dialog").waitFor({ state: "hidden" });
  d = await mcp("get", { id: d.id });
  assert.deepEqual(d.tags, ["当前迭代", "用户体验"]);
  assert.deepEqual(d.assigneeIds, ["product"]);
  assert.equal(new Date(d.plannedStart).toLocaleDateString("en-CA"), "2026-11-14");
  await f.getByRole("button", { name: "需求属性与排期" }).click();
  assert.equal(await f.getByLabel("计划开始日期").inputValue(), "2026-11-14");
  await f.getByRole("button", { name: "取消", exact: true }).click();
  pass("需求分组、处理角色、计划日期保存和重开，合并单 header");
  await f.getByRole("button", { name: "配置状态流程" }).click();
  assert.equal(await f.locator(".workflow-node").count(), 5);
  const canvas = f.getByLabel("状态流程画布", { exact: true }),
    canvasBox = await canvas.boundingBox();
  const transform = () =>
    f.locator(".workflow-graph").evaluate((e) => getComputedStyle(e).transform);
  const initialTransform = await transform();
  await page.mouse.move(canvasBox.x + 240, canvasBox.y + canvasBox.height - 60);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + 310, canvasBox.y + canvasBox.height - 35, { steps: 8 });
  await page.mouse.up();
  assert.notEqual(await transform(), initialTransform);
  await page.mouse.move(canvasBox.x + 220, canvasBox.y + 260);
  await page.mouse.wheel(0, -160);
  await canvas.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  assert.ok(Number((await transform()).match(/matrix\(([^,]+)/)[1]) > 0.8);
  await f.getByRole("button", { name: "恢复默认流程" }).click();
  await f.getByRole("button", { name: "在画布添加节点", exact: true }).click();
  await f
    .getByRole("complementary", { name: "阶段属性" })
    .getByRole("textbox")
    .first()
    .fill("图上阶段");
  assert.equal(await f.locator(".workflow-node").count(), 6);
  const autoEdge = f.getByRole("button", { name: "删除流转 草稿 到 图上阶段", exact: true });
  await autoEdge.focus();
  await page.keyboard.press("Delete");
  const port = await f.getByRole("button", { name: "从 草稿 添加流转", exact: true }).boundingBox(),
    target = await f.getByRole("button", { name: "选择阶段 图上阶段", exact: true }).boundingBox();
  await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 50, target.y + 30, { steps: 12 });
  await f.locator(".workflow-edge-preview").waitFor();
  await page.mouse.up();
  await autoEdge.waitFor();
  assert.equal(await f.locator(".workflow-edge-preview").count(), 0);
  await f.getByRole("button", { name: "在 图上阶段 后添加节点", exact: true }).click();
  assert.equal(await f.locator(".workflow-node").count(), 7);
  await f.locator(".workflow-node.selected .workflow-node-actions button").last().click();
  assert.equal(await f.locator(".workflow-node").count(), 6);
  await f.getByRole("button", { name: "选择阶段 图上阶段", exact: true }).click();
  await f.getByRole("button", { name: "从画布删除阶段 图上阶段", exact: true }).click();
  assert.equal(await f.locator(".workflow-node").count(), 5);
  await canvas.dblclick({ position: { x: 260, y: 330 } });
  assert.equal(await f.locator(".workflow-node").count(), 6);
  await f.locator(".workflow-node.selected>button").first().focus();
  await page.keyboard.press("Delete");
  assert.equal(await f.locator(".workflow-node").count(), 5);
  await f.getByRole("button", { name: "适应画布", exact: true }).click();
  await f.getByRole("button", { name: "恢复默认流程" }).click();
  pass("流程图画布真实平移、指针位置滚轮缩放、画布新增/删除、双击新增、拖拽预览连线与键盘删除");

  await f.getByRole("button", { name: "放大流程图" }).click();
  assert.match(await f.locator(".workflow-canvas-controls").innerText(), /90%/);
  await f.getByRole("button", { name: "缩小流程图" }).click();
  const draftNode = f.getByRole("button", { name: "选择阶段 草稿", exact: true });
  const nodeBefore = await draftNode.boundingBox();
  await page.mouse.move(nodeBefore.x + 35, nodeBefore.y + 22);
  await page.mouse.down();
  await page.mouse.move(nodeBefore.x + 65, nodeBefore.y + 42, { steps: 8 });
  await page.mouse.up();
  assert.ok((await draftNode.boundingBox()).x > nodeBefore.x + 20);
  await f.getByRole("button", { name: "从 草稿 添加流转", exact: true }).click();
  await f.getByRole("button", { name: "选择阶段 已完成", exact: true }).click();
  const newEdge = f.getByRole("button", { name: "删除流转 草稿 到 已完成", exact: true });
  await newEdge.waitFor();
  await newEdge.focus();
  await page.keyboard.press("Delete");
  assert.equal(await newEdge.count(), 0);
  await f.getByRole("textbox", { name: "新增阶段名称" }).fill("临时阶段");
  await f.getByRole("button", { name: "添加阶段", exact: true }).click();
  await f.getByRole("button", { name: "删除阶段 临时阶段", exact: true }).click();
  assert.equal(await f.locator(".workflow-node").count(), 5);
  await f.getByRole("button", { name: "恢复默认流程" }).click();
  await f.getByRole("textbox", { name: "新增阶段名称" }).fill("需求评审");
  await f.getByRole("button", { name: "添加阶段", exact: true }).click();
  await f
    .getByRole("complementary", { name: "阶段属性" })
    .getByRole("button", { name: "草稿", exact: true })
    .click();
  const reviewNode = f.getByRole("button", { name: "选择阶段 需求评审", exact: true });
  const reviewBefore = await reviewNode.boundingBox();
  await page.mouse.move(reviewBefore.x + 30, reviewBefore.y + 20);
  await page.mouse.down();
  await page.mouse.move(reviewBefore.x + 78, reviewBefore.y + 38, { steps: 8 });
  await page.mouse.up();
  await page.screenshot({ path: resolve(screens, "requirements-workflow-designer.png") });
  await f.getByRole("button", { name: "保存流程" }).click();
  await f.getByRole("dialog").waitFor({ state: "hidden" });
  d = await mcp("get", { id: d.id });
  const review = d.workflow.states.find((s) => s.label === "需求评审").id;
  assert.ok(d.workflow.transitions.some((e) => e.from === "draft" && e.to === review));
  assert.ok(d.workflow.layout[review].x > 80);
  await f.getByRole("button", { name: "配置状态流程" }).click();
  const reopened = await f
    .getByRole("button", { name: "选择阶段 需求评审", exact: true })
    .evaluate((e) => e.parentElement.style.left);
  assert.equal(reopened, d.workflow.layout[review].x + "px");
  await f.getByRole("button", { name: "取消", exact: true }).click();
  pass("默认流程图节点、真实拖动、缩放、连线增删、节点删除、恢复默认与布局保存重开");
  await f.getByRole("button", { name: "流转到 需求评审", exact: true }).click();
  await f.locator(".stage-current").filter({ hasText: "需求评审" }).waitFor();
  assert.equal((await mcp("get", { id: d.id })).status, review);
  await f.getByRole("button", { name: "流转到 草稿", exact: true }).click();
  await f.locator(".stage-current").filter({ hasText: "草稿" }).waitFor();
  assert.equal(await f.getByRole("combobox", { name: "流转需求状态" }).count(), 0);
  pass("自定义状态阶段、配置分支、实际流转与回退");
  await f.getByRole("textbox", { name: "评论内容" }).fill("请 @测");
  await f.getByRole("option", { name: "测试工程师", exact: true }).click();
  await f.getByRole("button", { name: "发布", exact: true }).click();
  await f.locator(".comment-body .lde-role").waitFor();
  d = await mcp("get", { id: d.id });
  assert.equal(d.mentions.find((m) => m.source === "comment").roleId, "qa");
  pass("需求评论 @角色显示与 Agent 关注点读取");
  await f.getByRole("tab", { name: "甘特图", exact: true }).click();
  await f.getByRole("region", { name: "需求执行甘特图" }).waitFor();
  assert.ok((await f.locator(".gantt-bar").count()) > 1);
  await page.screenshot({ path: resolve(screens, "requirements-activity-gantt.png") });
  await f.getByRole("button", { name: "展开甘特图" }).click();
  const expanded = f.getByRole("dialog", { name: "需求执行甘特图" });
  await expanded.waitFor();
  const wide = await expanded.boundingBox(),
    narrow = await f.locator(".discussion-panel").boundingBox();
  assert.ok(wide.width > narrow.width + 200);
  await page.screenshot({ path: resolve(screens, "requirements-expanded-gantt.png") });
  await expanded.locator(".gantt-bar").last().click();
  await expanded.waitFor({ state: "hidden" });
  await f.locator(".activity").first().waitFor();
  pass("甘特图显示计划与真实阶段活动，点击定位处理记录");
  await f.getByRole("button", { name: "返回需求列表" }).click();
  await f.getByRole("button", { name: /团队看板项目/ }).waitFor();
  assert.ok(
    await f
      .locator(".group-heading")
      .first()
      .evaluate(
        (e) =>
          e.querySelector("svg").getBoundingClientRect().left - e.getBoundingClientRect().left < 18,
      ),
  );
  await f.getByRole("combobox", { name: "需求分组方式" }).click();
  await f.getByRole("option", { name: "按自定义分组" }).click();
  await f.locator(".group-heading").filter({ hasText: "当前迭代" }).waitFor();
  await f.locator(".group-heading").filter({ hasText: "用户体验" }).waitFor();
  await page.screenshot({ path: resolve(screens, "requirements-grouped-tags.png") });
  await f.getByRole("combobox", { name: "筛选需求状态" }).click();
  await f.getByRole("option", { name: "需求评审", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await f.getByRole("button", { name: "甘特图", exact: true }).click();
  assert.ok((await f.locator(".gantt-bar").count()) >= 2);
  await page.screenshot({ path: resolve(screens, "requirements-management-gantt.png") });
  pass("统一需求表格、顶层需求与项目子分组、自建标签、多状态筛选与全局甘特图");
  // Explicit custom group management uses the same native database and preserves documents.
  await f.getByRole("button", { name: "需求列表", exact: true }).click();
  await f.getByRole("button", { name: "新建分组", exact: true }).click();
  await f.getByRole("textbox", { name: "分组名称", exact: true }).fill("独立验收分组");
  await f.getByRole("button", { name: "创建分组", exact: true }).click();
  await f.getByRole("dialog").waitFor({ state: "hidden" });
  await f.getByRole("button", { name: "管理分组 独立验收分组", exact: true }).click();
  await f.getByRole("textbox", { name: "搜索分组需求" }).fill("迭代计划与角色协作");
  await f.locator(".group-document-picker label").first().getByRole("checkbox").check();
  await f.getByRole("textbox", { name: "分组名称", exact: true }).fill("交付验收分组");
  await f.getByRole("button", { name: "保存分组", exact: true }).click();
  await f.getByRole("dialog").waitFor({ state: "hidden" });
  await f.getByRole("button", { name: "管理分组 交付验收分组", exact: true }).waitFor();
  assert.equal(await f.locator(".requirements-table").count(), 1);
  assert.equal(await f.locator(".req-table-head").count(), 1);
  assert.equal(await f.getByText("游离需求", { exact: true }).count(), 0);
  assert.ok((await mcp("get", { id: d.id })).tags.includes("交付验收分组"));
  await f.getByRole("textbox", { name: "搜索需求", exact: true }).fill("需求");
  await page.waitForTimeout(500);
  await f.locator(".requirements-table").evaluate((e) => e.closest(".hub-main")?.scrollTo(0, 0));
  await page.screenshot({ path: resolve(screens, "requirements-unified-table-groups.png") });
  await f.getByRole("textbox", { name: "搜索需求", exact: true }).fill("");
  await f.getByRole("button", { name: "管理分组 交付验收分组", exact: true }).click();
  await f.getByRole("button", { name: "删除分组", exact: true }).click();
  const confirmation = f.getByRole("dialog", { name: "删除分组", exact: true });
  await confirmation.getByRole("button", { name: "取消", exact: true }).waitFor();
  const cancelStyle = await confirmation
    .getByRole("button", { name: "取消", exact: true })
    .evaluate((e) => ({
      color: getComputedStyle(e).color,
      background: getComputedStyle(e).backgroundColor,
    }));
  assert.notEqual(cancelStyle.color, cancelStyle.background);
  await confirmation.getByRole("button", { name: "删除分组", exact: true }).click();
  await f.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal((await mcp("get", { id: d.id })).tags.includes("交付验收分组"), false);
  assert.equal((await mcp("get", { id: d.id })).title, "迭代计划与角色协作");
  pass("明确新建分组入口、空分组持久化、管理需求归属、原子重命名和删除保留文档");
  // In-chat references are metadata-only; bodies are fetched on demand by the Agent.
  await page.evaluate(() => {
    window.__qa.hub.getState().update({ page: "workbench", tool: null, activeSession: "a" });
  });
  const composer = page.locator(
    '.composer .tiptap, .composer-editor .tiptap, [data-placeholder="发送消息"]',
  );
  const all = page.locator('.tiptap[contenteditable="true"]');
  await all.first().fill("@迭代计划");
  await page.getByRole("option").filter({ hasText: "迭代计划与角色协作" }).waitFor();
  await page.getByRole("option").filter({ hasText: "迭代计划与角色协作" }).click();
  assert.match(await all.first().innerText(), /迭代计划与角色协作/);
  pass("主会话 @搜索并选择需求引用");
}

export async function verifyAgentMarkdown({ page, f, mcp, screens, pass }) {
  const markdownBody = [
    "# 开发范围",
    "",
    "交付 **检查清单**。",
    "",
    "- [x] 提交验收",
    "",
    "| 项目 | 状态 |",
    "| --- | --- |",
    "| 登录 | 通过 |",
  ].join("\n");
  await mcp("create", {
    title: "Agent Markdown 排版验收",
    text: markdownBody,
    sessionIds: [],
    projectIds: [],
    commandId: randomUUID(),
  });
  await f.getByRole("button", { name: /Agent Markdown 排版验收/ }).click();
  const prose = f.locator(".requirement-prose");
  await prose.getByRole("heading", { name: "开发范围", exact: true }).waitFor();
  assert.equal(await prose.locator("strong").textContent(), "检查清单");
  assert.equal(await prose.locator("table th").count(), 2);
  assert.equal(await prose.locator('li[data-type="taskItem"][data-checked="true"]').count(), 1);
  await page.screenshot({ path: resolve(screens, "requirements-agent-markdown.png") });
  await f.getByRole("button", { name: "返回需求列表" }).click();
  pass("Agent 工具按富文本渲染 Markdown 标题、加粗、任务列表及表格");
}
