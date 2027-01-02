/* eslint-disable no-restricted-syntax -- This file is a browser verification runner. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import less from "less";
import { chromium, webkit } from "playwright";

// The production plugin bundle is rendered against explicit protocol fixtures.
// These captures verify presentation and navigation, not physical-device runs.
const root = fileURLToPath(new URL("../../../", import.meta.url));
const useWebKit = process.env.LUMO_QA_WEBKIT === "1";
const output = resolve(
  root,
  process.env.LUMO_QA_OUTPUT || `work/team-console-collaboration-qa${useWebKit ? "-webkit" : ""}`,
);
await mkdir(output, { recursive: true });
const now = Date.now();
const tasks = [
  {
    id: "plan",
    roleId: "lead",
    title: "梳理协作范围与验收条件",
    phase: "plan",
    status: "completed",
    dependsOn: [],
    contextSources: ["objective"],
  },
  {
    id: "cli",
    roleId: "dev",
    title: "校验 CLI 规则与 Linux 兼容策略",
    phase: "work",
    status: "running",
    dependsOn: ["plan"],
    handoffFrom: ["plan"],
    attemptId: "cli-2",
    contextSources: ["brief", "outcome:plan"],
    instruction: "核实跨平台参数行为，保留环境与验证证据；遇到不兼容策略先确认。",
  },
  {
    id: "docs",
    roleId: "writer",
    title: "补充安装与设备连接说明",
    phase: "work",
    status: "completed",
    dependsOn: ["plan"],
    handoffFrom: ["plan"],
    attemptId: "docs-1",
    contextSources: ["brief"],
  },
  {
    id: "review",
    roleId: "qa",
    title: "独立复核整合后的代码与文档",
    phase: "review",
    status: "pending",
    dependsOn: ["cli", "docs"],
    handoffFrom: ["docs"],
    waitingReason: "等待兼容策略确认和最终成果版本。",
  },
];
const fixture = {
  version: 2,
  session: { id: "ui-fixture", name: "完善命令行工具的跨平台协作" },
  roles: [
    { id: "lead", name: "项目统筹" },
    { id: "dev", name: "开发工程师", manageable: true },
    { id: "writer", name: "文档作者" },
    { id: "qa", name: "质量复核" },
  ],
  devices: [
    { id: "local", name: "本机", status: "local", workspaceName: "Lumo" },
    {
      id: "linux",
      name: "Linux-Dev-04",
      status: "offline",
      workspaceName: "Lumo",
      projectPath: "/work/Lumo",
    },
    { id: "studio", name: "MacStudio", status: "connected", workspaceName: "Lumo", enabled: true },
  ],
  attempts: [
    {
      id: "cli-1",
      taskId: "cli",
      deviceId: "local",
      deviceName: "本机",
      status: "stopped",
      startedAt: now - 150000,
      endedAt: now - 100000,
      sessionId: "old-session",
      executionSite: {
        runId: "cli-1",
        directory: "/old/Lumo/.worktrees/cli",
        isolation: "worktree",
        additionalDirectories: [],
        locationSource: "workspace",
        verification: { status: "stopped", at: now - 100000, source: "control" },
      },
    },
    {
      id: "cli-2",
      taskId: "cli",
      deviceId: "linux",
      deviceName: "Linux-Dev-04",
      status: "running",
      acceptanceStatus: "accepted",
      cwd: "/work/Lumo-cli",
      workspaceName: "Lumo",
      branch: "task/cli-compatibility",
      baseRevision: "a86c72f",
      agentName: "Claude Code",
      model: "configured-model",
      reasoningEffort: "medium",
      startedAt: now - 60000,
      sessionId: "remote-cli",
      executionSite: {
        runId: "cli-2",
        directory: "/work/Lumo-cli",
        isolation: "project",
        additionalDirectories: ["/work/cli-docs"],
        locationSource: "launch",
        verification: { status: "accepted", at: now - 60000, source: "run" },
      },
    },
    {
      id: "docs-1",
      taskId: "docs",
      deviceId: "studio",
      deviceName: "MacStudio",
      status: "completed",
      startedAt: now - 100000,
      endedAt: now - 20000,
      sessionId: "remote-docs",
    },
  ],
  actionRequests: [
    {
      id: "decision-cli",
      kind: "question",
      title: "选择 Linux 兼容策略",
      detail: "两种策略会影响已有参数行为，需要确认后继续。",
      taskId: "cli",
      attemptId: "cli-2",
      status: "pending",
    },
    {
      id: "reconcile-cli",
      kind: "reconcile",
      title: "核对远端执行",
      taskId: "cli",
      attemptId: "cli-2",
      status: "pending",
    },
  ],
  handoffs: [
    {
      id: "docs-review",
      title: "设备连接说明的公开交接",
      summary: "已补充连接与恢复步骤，待质量复核核对实际流程。",
      taskId: "docs",
      fromRoleId: "writer",
      toTaskIds: ["review"],
      artifactVersion: "docs-v2",
      at: now - 20000,
    },
  ],
  artifacts: [
    {
      id: "docs-file",
      taskId: "docs",
      attemptId: "docs-1",
      title: "设备连接说明",
      path: "docs/connection.md",
      version: "docs-v2",
      summary: "安装、连接和断线恢复步骤。",
    },
  ],
  capabilities: {
    exactExecutionNavigation: true,
    actions: [
      "focus",
      "supplement",
      "reconcile",
      "source-session",
      "changes",
      "artifact",
      "manage-role",
    ],
  },
  messages: [
    {
      id: "m-plan",
      taskId: "plan",
      roleId: "lead",
      name: "项目统筹",
      role: "assistant",
      text: "开发与文档可并行，最终由质量角色独立复核。",
      time: now - 130000,
      finishedAt: now - 120000,
      status: "completed",
    },
    {
      id: "m-cli",
      taskId: "cli",
      attemptId: "cli-2",
      roleId: "dev",
      name: "开发工程师",
      role: "assistant",
      text: "已核对 38 项用例，兼容策略需要确认后继续。",
      time: now - 60000,
      status: "approval",
      tools: [{ id: "test", name: "运行兼容性检查", status: "completed" }],
      configuration: { model: "configured-model", reasoningEffort: "medium" },
    },
    {
      id: "m-docs",
      taskId: "docs",
      attemptId: "docs-1",
      roleId: "writer",
      name: "文档作者",
      role: "assistant",
      text: "连接说明已更新，请按交付版本复核。",
      time: now - 100000,
      finishedAt: now - 20000,
      status: "completed",
    },
  ],
  resources: [],
  run: {
    id: "run",
    status: "active",
    coordinatorId: "lead",
    tasks,
    artifacts: [],
    requirements: [{ id: "r1", description: "连接及恢复行为具有真实验证证据", taskIds: ["cli"] }],
    review: { checks: [] },
    planning: {
      brief: "保持现有工作台操作；开发和文档分工，核实实际环境后整合。",
      reason: "按开发、文档和独立复核能力分配任务。",
    },
  },
};
const themeFile = resolve(root, "apps/desktop/src/theme.less");
const theme = (await less.render(await readFile(themeFile, "utf8"), { filename: themeFile })).css;
const panel = await readFile(resolve(root, "plugins/team-console/panel.html"), "utf8");
const script = await readFile(resolve(root, "plugins/team-console/index.js"), "utf8");
const runtime = `window.__snapshot=${JSON.stringify(fixture)};window.__actions=[];window.__listeners={};window.__failure=false;window.__holdActions=false;
window.lumo={invoke:async(method,args)=>{if(method==='collaboration.snapshot'){if(window.__failure)throw Error('fixture connection interrupted');return structuredClone(window.__snapshot)}if(method==='collaboration.action'){window.__actions.push(args);if(window.__holdActions)await new Promise(r=>window.__releaseAction=r);return {opened:true}}if(method==='collaboration.openResource')return {opened:true};throw Error('Unexpected method '+method)},on:(name,callback)=>{(window.__listeners[name]??=[]).push(callback);return()=>{window.__listeners[name]=window.__listeners[name].filter(x=>x!==callback)}}};window.__emit=(event,payload)=>window.__listeners[event]?.forEach(fn=>fn(payload));`;
const server = createServer(async (request, response) => {
  if (request.url === "/bundle.js") {
    response.setHeader("content-type", "text/javascript");
    response.end(script);
    return;
  }
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(
    `<html lang="zh-CN" data-lumo-plugin data-theme="light"><head><meta charset="utf-8"><style>${theme}</style></head><body>${panel}<script>${runtime}</script><script src="/bundle.js"></script></body></html>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const engines = process.env.LUMO_QA_PLAYWRIGHT
  ? await import(pathToFileURL(resolve(process.env.LUMO_QA_PLAYWRIGHT)).href)
  : { chromium, webkit };
const browser = await (useWebKit ? engines.webkit : engines.chromium).launch({
  headless: true,
  ...(useWebKit ? {} : { channel: "chrome" }),
});
const page = await browser
  .newPage({ viewport: { width: 540, height: 850 } })
  .catch(async (error) => {
    await browser.close();
    server.close();
    throw error;
  });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByTestId("console-task-cli").waitFor();
  assert.equal(await page.getByTestId("console-view-roles").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("canvas").count(), 0);
  const attention = page.getByTestId("console-attention");
  assert.match(await attention.innerText(), /需要我处理\s*1/);
  assert.match(
    await attention.innerText(),
    /开发工程师 · 校验 CLI 规则与 Linux 兼容策略 · Linux-Dev-04/,
  );
  assert.doesNotMatch(await attention.innerText(), /核对远端执行/);
  assert.match(await page.getByTestId("console-execution-alerts").innerText(), /核对远端执行/);
  await attention.getByRole("button", { name: "前往回答" }).click();
  assert.deepEqual(await page.evaluate(() => window.__actions.pop()), {
    action: "focus",
    requestId: "decision-cli",
    taskId: "cli",
    attemptId: "cli-2",
  });
  await attention.getByRole("button", { name: "查看执行" }).click();
  assert.match(
    await page
      .getByTestId("console-detail")
      .getByRole("combobox", { name: "查看执行尝试" })
      .innerText(),
    /第 2 次执行/,
  );
  await page.getByRole("button", { name: "关闭执行现场" }).click();
  for (const width of [320, 540, 1120]) {
    await page.setViewportSize({ width, height: 850 });
    for (const appearance of ["light", "dark", "custom"]) {
      await page.evaluate((appearance) => {
        document.documentElement.dataset.theme = appearance === "dark" ? "dark" : "light";
        document.documentElement.dataset.customTheme = appearance === "custom" ? "true" : "false";
        if (appearance === "custom") {
          document.documentElement.style.setProperty("--custom-accent", "#74669d");
          document.documentElement.style.setProperty("--custom-on-accent", "#fff");
        }
      }, appearance);
      await page.evaluate(async () => {
        await Promise.all(
          document
            .getAnimations()
            .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
      await page.screenshot({ path: resolve(output, `roles-${width}-${appearance}.png`) });
      const overflow = await page.evaluate(() => ({
        html: document.documentElement.scrollWidth > innerWidth,
        console: document.querySelector(".console").scrollWidth > innerWidth,
      }));
      assert.deepEqual(overflow, { html: false, console: false });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const listAlignment = await page.evaluate(() => {
    const bounds = (selector) => document.querySelector(selector).getBoundingClientRect();
    const input = bounds('[data-testid="console-attention"]');
    const recovery = bounds('[data-testid="console-execution-alerts"]');
    const requestCopy = bounds(".attention-input .attention-copy");
    const requestActions = bounds(".attention-input .attention-actions");
    const sameRightEdge = (selector) => {
      const edges = [...document.querySelectorAll(selector)].map(
        (element) => element.getBoundingClientRect().right,
      );
      return edges.length > 1 && edges.every((edge) => Math.abs(edge - edges[0]) <= 1);
    };
    return {
      sameInset: input.left === bounds(".task-group").left,
      alertsInOneRow: input.top === recovery.top && input.right < recovery.left,
      actionsBesideCopy:
        requestCopy.right < requestActions.left && requestActions.top < requestCopy.bottom,
      statusChipsRightAligned: sameRightEdge(".task-row-status .task-status"),
      workspaceActionsRightAligned: sameRightEdge(".task-row-actions .task-workspace-button"),
    };
  });
  assert.deepEqual(listAlignment, {
    sameInset: true,
    alertsInOneRow: true,
    actionsBesideCopy: true,
    statusChipsRightAligned: true,
    workspaceActionsRightAligned: true,
  });
  await page.setViewportSize({ width: 540, height: 850 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.dataset.customTheme = "false";
  });
  await page.getByTestId("console-view-devices").click();
  await page.getByTestId("devices-group-linux").waitFor();
  await page.screenshot({ path: resolve(output, "devices-540.png") });
  await page
    .getByTestId("console-task-cli")
    .getByRole("button", { name: "查看执行现场：校验 CLI 规则与 Linux 兼容策略" })
    .click();
  const detail = page.getByTestId("console-detail");
  await detail.waitFor();
  const environment = detail.getByTestId("console-execution-environment");
  const environmentToggle = environment.locator("summary");
  const site = environment.locator(".detail-facts");
  assert.equal(await environment.getAttribute("open"), null);
  assert.equal(await site.isVisible(), false);
  await detail.getByRole("status").filter({ hasText: "执行电脑离线" }).waitFor();
  await environmentToggle.click();
  assert.match(await site.innerText(), /共享项目目录/);
  assert.match(await site.innerText(), /上次宿主核验/);
  assert.match(await site.innerText(), /宿主已受理/);
  assert.match(await site.innerText(), /\/work\/cli-docs/);
  assert.equal(
    await site.locator("time").getAttribute("datetime"),
    new Date(now - 60000).toISOString(),
  );
  await page.getByTestId("detail-tab-environment").click();
  assert.match(await page.getByTestId("console-detail").innerText(), /\/work\/Lumo-cli/);
  const switchLanguage = (locale) =>
    page.evaluate((locale) => {
      document.documentElement.lang = locale;
      window.dispatchEvent(new Event("lumo:language-change"));
    }, locale);
  await switchLanguage("en");
  await page.getByText("Environment and session", { exact: true }).waitFor();
  await page.getByText("Execution configuration used", { exact: true }).waitFor();
  assert.equal(
    await page.getByTestId("detail-tab-environment").getAttribute("aria-selected"),
    "true",
  );
  for (const width of [320, 540, 1120]) {
    await page.setViewportSize({ width, height: 850 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await page.screenshot({ path: resolve(output, `en-environment-${width}.png`) });
  }
  await page.setViewportSize({ width: 540, height: 850 });
  await switchLanguage("zh-CN");
  await page.getByText("环境与会话", { exact: true }).waitFor();
  await page.screenshot({ path: resolve(output, "environment-540.png") });
  await page.evaluate(() => window.__emit("collaboration.changed"));
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="detail-tab-environment"]')
        .getAttribute("aria-selected") === "true",
  );
  await page.getByTestId("detail-tab-record").click();
  const attempts = page.getByRole("combobox", { name: "查看执行尝试" });
  await attempts.click();
  const attemptMenu = page.getByRole("listbox");
  await attemptMenu.waitFor();
  const menuBounds = await attemptMenu.boundingBox();
  assert.ok(menuBounds && menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= 540);
  await page.keyboard.press("Escape");
  await attemptMenu.waitFor({ state: "hidden" });
  assert.ok(await page.getByTestId("console-detail").isVisible());
  await attempts.click();
  await page.getByRole("option", { name: /第 1 次执行/ }).click();
  assert.equal(await environment.getAttribute("open"), null);
  assert.equal(await site.isVisible(), false);
  await environmentToggle.click();
  assert.match(await site.innerText(), /\/old\/Lumo\/\.worktrees\/cli/);
  assert.match(await site.innerText(), /独立 Git 工作副本/);
  assert.match(await site.innerText(), /宿主已确认停止/);
  assert.doesNotMatch(await site.innerText(), /\/work\/Lumo-cli/);
  assert.doesNotMatch(await detail.innerText(), /执行电脑离线/);
  assert.doesNotMatch(await page.getByTestId("console-detail").innerText(), /已核对 38 项/);
  assert.match(await page.getByTestId("console-detail").innerText(), /历史执行/);
  await page.getByTestId("console-detail").getByRole("button", { name: "回到这次执行" }).click();
  assert.equal(await page.evaluate(() => window.__actions.pop().attemptId), "cli-1");
  await page.evaluate(() => {
    delete window.__snapshot.capabilities.exactExecutionNavigation;
    window.__emit("collaboration.changed");
  });
  const returnToExecution = page.getByTestId("console-detail").getByTestId("action-source-session");
  await returnToExecution.waitFor({ state: "detached" });
  await page.getByRole("combobox", { name: "查看执行尝试" }).click();
  await page.getByRole("option", { name: /第 2 次执行/ }).click();
  await returnToExecution.waitFor();
  assert.equal(
    await page.getByTestId("console-detail").getByTestId("action-supplement").count(),
    0,
  );
  await page.evaluate(() => {
    window.__snapshot.devices.find((device) => device.id === "linux").status = "connected";
    window.__emit("collaboration.changed");
  });
  await page.getByTestId("console-detail").getByTestId("action-supplement").waitFor();
  await page.evaluate(() => (window.__holdActions = true));
  const supplement = page.getByTestId("console-detail").getByTestId("action-supplement");
  await supplement.click();
  assert.equal(await supplement.isDisabled(), true);
  assert.equal(await page.evaluate(() => window.__actions.length), 1);
  await page.evaluate(() => {
    window.__releaseAction();
    window.__holdActions = false;
  });
  await page.waitForFunction(
    () =>
      !document.querySelector('[data-testid="console-detail"] [data-testid="action-supplement"]')
        .disabled,
  );
  assert.equal(await page.evaluate(() => window.__actions[0].attemptId), "cli-2");
  const manageRole = page.getByTestId("console-detail").getByTestId("action-manage-role");
  await manageRole.click();
  assert.equal(await page.evaluate(() => window.__actions.at(-1).action), "manage-role");
  assert.equal(await page.evaluate(() => window.__actions.at(-1).taskId), "cli");
  assert.equal(await page.getByTestId("console-detail").isVisible(), true);
  await page.keyboard.press("Escape");
  await page.getByTestId("console-view-handoffs").click();
  assert.match(await page.locator(".handoff-list").innerText(), /可供引用/);
  assert.doesNotMatch(await page.locator(".handoff-list").innerText(), /已记录使用/);
  await page.screenshot({ path: resolve(output, "handoffs-540.png") });
  await page.getByTestId("console-view-roles").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(
    await page.getByTestId("console-view-devices").getAttribute("aria-selected"),
    "true",
  );
  await page.getByTestId("console-view-roles").click();
  await page
    .getByTestId("console-task-cli")
    .getByRole("button", { name: /查看执行现场/ })
    .click();
  await page.setViewportSize({ width: 1120, height: 850 });
  await page.screenshot({ path: resolve(output, "detail-wide-1120.png") });
  await page.evaluate(() => {
    window.__failure = true;
    window.__emit("collaboration.changed");
  });
  await page.getByText("更新失败，保留已读取的记录。").waitFor();
  assert.equal(await page.getByTestId("console-detail").isVisible(), true);
  await page.evaluate(() => {
    window.__failure = false;
    window.__snapshot.capabilities.actions = [];
    window.__emit("collaboration.changed");
  });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="action-supplement"]').length === 0,
  );
  await page.getByRole("button", { name: "关闭执行现场" }).click();
  await page.getByRole("button", { name: "查看任务关系图" }).click();
  await page.locator(".pipeline-node").first().waitFor();
  const relationshipLayout = await page.evaluate(() => {
    const roster = document.querySelector(".network-roster");
    const agent = roster?.querySelector(".lumo-button");
    const beam = document.querySelector(".assignment-beam");
    const rosterBox = roster?.getBoundingClientRect();
    const agentBox = agent?.getBoundingClientRect();
    return {
      rosterPosition: roster && getComputedStyle(roster).position,
      agentDisplay: agent && getComputedStyle(agent).display,
      agentInsideRoster:
        !!rosterBox &&
        !!agentBox &&
        agentBox.left >= rosterBox.left &&
        agentBox.right <= rosterBox.right + 1,
      beamStroke: beam && getComputedStyle(beam).stroke,
      beamDash: beam && getComputedStyle(beam).strokeDasharray,
    };
  });
  assert.equal(relationshipLayout.rosterPosition, "absolute");
  assert.equal(relationshipLayout.agentDisplay, "grid");
  assert.equal(relationshipLayout.agentInsideRoster, true);
  assert.notEqual(relationshipLayout.beamStroke, "rgb(0, 0, 0)");
  assert.equal(relationshipLayout.beamDash, "5px, 4px");
  await page.screenshot({ path: resolve(output, "relationship-1120.png") });
  await page.getByRole("button", { name: /执行记录/ }).click();
  await page.getByRole("separator", { name: "调整运行监控高度" }).focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.getByRole("separator").getAttribute("aria-valuenow"), "196");
  await page.evaluate(() => {
    const snapshot = window.__snapshot;
    delete snapshot.devices;
    delete snapshot.attempts;
    delete snapshot.handoffs;
    delete snapshot.actionRequests;
    snapshot.run.tasks.forEach((task) => delete task.attemptId);
    window.__emit("collaboration.changed");
  });
  await page.getByRole("button", { name: "查看任务关系图" }).click();
  await page.getByTestId("console-task-cli").waitFor();
  await page.evaluate(() => {
    window.__snapshot = null;
    window.__emit("context.changed");
  });
  await page.getByTestId("console-empty").waitFor();
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        ok: true,
        browsers: [useWebKit ? "webkit" : "chrome"],
        widths: [320, 540, 1120, 1440],
        themes: ["light", "dark", "custom"],
        checks: [
          "default-role-view",
          "needs-my-input-is-separate-and-targets-the-original-request",
          "wide-role-list-and-attention-share-the-same-inset",
          "task-status-chips-and-workspace-actions-right-align",
          "device-and-handoff-views",
          "task-attempt-detail",
          "execution-environment-starts-collapsed-for-each-attempt",
          "attempt-menu-fits-narrow-detail-and-escape-dismisses-only-the-menu",
          "exact-execution-navigation-uses-host-capability",
          "historical-output-boundary",
          "action-receipt",
          "manage-role-uses-host-action-and-retains-scene",
          "keyboard-tabs-and-back",
          "refresh-retains-detail",
          "host-language-change-retains-detail-and-fits-english-layout",
          "capability-visibility",
          "v2-fallback",
          "relationship-and-deck",
          "empty-state",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log(`Team console UI verified: ${output}`);
} finally {
  await browser.close();
  server.close();
}
