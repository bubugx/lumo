import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const output = resolve(
  process.env.LUMO_QA_WEBKIT === "1" ? "work/team-console-qa-webkit" : "work/team-console-qa",
);
await mkdir(output, { recursive: true });
const roles = [
  ["lead", "项目统筹"],
  ["dev", "开发工程师"],
  ["writer", "文档作者"],
  ["qa", "质量复核"],
  ["unused", "视觉专家"],
].map(([id, name]) => ({ id, name, color: "#8a9d89", identity: "PRIVATE IDENTITY" }));
const now = Date.now(),
  tasks = [
    ["plan", "lead", "规划与派工", "plan", "completed", []],
    ["build", "dev", "实现销售汇总工具", "work", "running", ["plan"]],
    ["docs", "writer", "编写使用文档", "work", "completed", ["plan"]],
    ["review", "qa", "独立验证代码与文档", "review", "pending", ["build", "docs"]],
    ["deliver", "lead", "整合结果并交付", "deliver", "pending", ["review"]],
  ].map(([id, roleId, title, phase, status, dependsOn]) => ({
    id,
    roleId,
    title,
    phase,
    status,
    dependsOn,
    handoffFrom: dependsOn.includes("plan") ? ["plan"] : [],
    contextSources: ["objective", "brief"],
    instruction: "核对实际文件、接口和验收证据",
  }));
const timeline = tasks.flatMap((t, i) => [
  {
    ...t,
    taskId: t.id,
    id: "start" + i,
    status: t.status === "pending" ? "pending" : "running",
    at: now - 12000 + i * 1000,
  },
  ...(t.status === "completed"
    ? [{ ...t, taskId: t.id, id: "end" + i, at: now - 7000 + i * 1000 }]
    : []),
]);
const session = {
  id: "qa",
  name: "销售工具开发与交付",
  mode: "team",
  roleIds: [],
  status: "thinking",
  messages: [
    {
      id: "m",
      role: "assistant",
      name: "开发工程师",
      roleId: "dev",
      teamRunId: "run",
      teamTaskId: "build",
      time: now - 11000,
      status: "thinking",
      agentConfiguration: {
        model: "configured-model",
        provider: "configured",
        reasoningEffort: "medium",
      },
      agentHealth: {
        state: "retrying",
        detail: "模型服务连接中断（HTTP 502），提供方正在重试",
        idleMs: 80000,
        at: now,
      },
      blocks: [
        { id: "text", type: "text", text: "已生成模块，正在执行验证。" },
        { id: "secret", type: "thought", text: "PRIVATE THOUGHT" },
      ],
    },
  ],
  teamRun: {
    id: "run",
    coordinatorId: "lead",
    selectionMode: "auto",
    availableRoleIds: roles.map((r) => r.id),
    memberIds: ["lead", "dev", "writer", "qa"],
    status: "active",
    tasks,
    timeline,
    requirements: [{ id: "normal", description: "正常与非法输入均经过测试", taskIds: ["build"] }],
    governance: {
      kind: "development",
      complexity: "standard",
      brief: "实现 Node.js CSV 工具；统一整数和中文城市口径；开发与文档分工，质量角色独立重算。",
      reason: "按开发、文档与独立质量能力选择，视觉角色无关。",
      reviewerId: "qa",
      artifacts: [],
    },
    context: { policy: "task-isolated-recall", records: 12 },
  },
};
const manifest = JSON.parse(await readFile("plugins/team-console/lumo.plugin.json")),
  plugin = {
    id: manifest.id,
    manifest,
    enabled: true,
    panelHtml: await readFile("plugins/team-console/panel.html", "utf8"),
    script: await readFile("plugins/team-console/index.js", "utf8"),
  };
await writeFile(resolve(output, "fixture.json"), JSON.stringify({ roles, session }));
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from 'react';import{createRoot}from'react-dom/client';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import{create}from'zustand';window.__store=create(()=>({...${JSON.stringify({ roles, sessions: [session], activeSession: "qa", plugins: [plugin], page: "workbench" })},save:async()=>{},notify:()=>{}}));function Host(){const[visible,setVisible]=React.useState(true);window.__setVisible=setVisible;return <PluginHost visible={visible} plugin={window.__store.getState().plugins[0]}/>};createRoot(document.getElementById('root')).render(<Host/>);`,
  },
  bundle: true,
  define: { "import.meta.env.DEV": "false", "import.meta.env.VITE_LUMO_API": "undefined" },
  format: "iife",
  outfile: resolve(output, "host.js"),
  plugins: [
    {
      name: "qa-store",
      setup(b) {
        b.onResolve({ filter: /(?:^|\/)bridge$/ }, () => ({
          path: "bridge",
          namespace: "qa-bridge",
        }));
        b.onLoad({ filter: /.*/, namespace: "qa-bridge" }, () => ({
          resolveDir: process.cwd(),
          contents:
            "export * from '" +
            resolve("apps/desktop/src/lib/bridge.ts") +
            "';export async function call(command){if(command==='session_deliveries')return {resources:[],errors:[]};throw Error('Unexpected native call '+command)}",
          loader: "js",
        }));
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: "store", namespace: "qa" }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=s=>window.__store(s);useHub.getState=()=>window.__store.getState();useHub.subscribe=(...a)=>window.__store.subscribe(...a);",
          loader: "js",
        }));
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  if (req.url === "/") {
    res.setHeader("content-type", "text/html");
    res.end(
      '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="qa"><style>html,body,#root,.plugin-runtime-container,iframe{height:100%;width:100%;margin:0;border:0}.plugin-runtime-loading{display:none}</style><div id="root"></div><script src="/host.js"></script>',
    );
  } else {
    res.setHeader("content-type", "text/javascript");
    res.end(await readFile(resolve(output, "host.js")));
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await (process.env.LUMO_QA_WEBKIT === "1" ? webkit : chromium).launch({
    headless: true,
    ...(process.env.LUMO_QA_WEBKIT === "1" ? {} : { channel: "chrome" }),
  }),
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } }),
  errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  const f = page.frameLocator("iframe");
  await f.locator('[data-role-node="dev"]').waitFor();
  const centeredControls = async () => {
    const positions = await f
      .locator(
        ".console-live>button,.network-controls>button,.popover-heading>button,.drawer-surface>header>button",
      )
      .evaluateAll((buttons) =>
        buttons.map((button) => {
          const b = button.getBoundingClientRect(),
            s = button.querySelector("svg").getBoundingClientRect();
          return {
            label: button.getAttribute("aria-label"),
            dx: Math.abs(s.left + s.width / 2 - (b.left + b.width / 2)),
            dy: Math.abs(s.top + s.height / 2 - (b.top + b.height / 2)),
            inside:
              s.left >= b.left && s.right <= b.right && s.top >= b.top && s.bottom <= b.bottom,
          };
        }),
      );
    for (const p of positions)
      assert(p.dx <= 0.6 && p.dy <= 0.6 && p.inside, "icon not centered: " + JSON.stringify(p));
    const zoom = await f.locator(".network-controls output").evaluate((e) => {
      const a = e.getBoundingClientRect(),
        b = e.parentElement.getBoundingClientRect();
      return Math.abs(a.top + a.height / 2 - (b.top + b.height / 2));
    });
    assert(zoom <= 0.6, "zoom percentage is not vertically centered");
    const groups = await f
      .locator(".header-controls>button,.deck-header nav>button,.run-state")
      .evaluateAll((elements) =>
        elements.map((e) => {
          const b = e.getBoundingClientRect(),
            s = e.querySelector("svg").getBoundingClientRect();
          return {
            label: e.textContent.trim(),
            dy: Math.abs(s.top + s.height / 2 - b.top - b.height / 2),
          };
        }),
      );
    for (const g of groups)
      assert(g.dy <= 0.6, "label/icon group not centered: " + JSON.stringify(g));
  };
  await centeredControls();
  await f.locator(".console-live").screenshot({ path: resolve(output, "header-controls.png") });
  await f
    .locator(".network-controls")
    .screenshot({ path: resolve(output, "network-controls.png") });
  assert.equal(await f.locator("[data-role-node]").count(), 4);
  assert.equal(await f.locator(".network-edge").count(), 5);
  assert.equal(
    await f
      .locator(".network-edge")
      .evaluateAll((nodes) => nodes.every((n) => n.getAttribute("d").includes(" C "))),
    true,
    "all connectors use curves",
  );
  assert.equal(
    await f.locator(".dispatch-packet").count(),
    0,
    "stalled model must not display active flow packets",
  );
  assert.equal(
    await f.getByRole("region", { name: "执行阻塞与故障" }).count(),
    0,
    "long fault does not occupy network",
  );
  await f.getByRole("button", { name: /需要关注/ }).click();
  assert(
    (await f.getByRole("region", { name: "执行阻塞与故障" }).innerText()).includes("模型连接故障"),
  );
  await f.getByText("故障信息", { exact: true }).click();
  assert(
    (await f.getByRole("region", { name: "执行阻塞与故障" }).innerText()).includes("HTTP 502"),
  );
  await f.getByRole("button", { name: "收起顶部信息" }).click();
  assert(!(await f.locator("body").innerText()).includes("PRIVATE"));
  assert(!(await f.locator("body").innerText()).includes("视觉专家"));
  const noOverflow = () =>
    f
      .locator("html")
      .evaluate(
        (e) =>
          e.scrollWidth <= e.clientWidth + 1 &&
          e.scrollHeight <= e.clientHeight + 1 &&
          document.body.scrollHeight <= e.clientHeight + 1,
      );
  assert(await noOverflow());
  await f.getByRole("button", { name: "适应窗口", exact: true }).click();
  assert(
    await f.locator(".network-canvas").evaluate((e) => {
      const a = e.getBoundingClientRect(),
        b = e.parentElement.getBoundingClientRect();
      return (
        a.left >= b.left && a.right <= b.right + 1 && a.top >= b.top && a.bottom <= b.bottom + 1
      );
    }),
  );
  await page.screenshot({ path: resolve(output, "team-console-active.png") });
  await f.getByRole("button", { name: /参与角色/ }).click();
  await f.getByRole("region", { name: "参与角色", exact: true }).waitFor();
  await centeredControls();
  assert(await noOverflow());
  await f.getByRole("button", { name: "收起顶部信息" }).click();
  await f.getByRole("button", { name: /上下文/ }).click();
  assert((await f.getByRole("region", { name: "全局上下文" }).innerText()).includes("Node.js CSV"));
  await f.getByRole("button", { name: "收起顶部信息" }).click();
  await f.locator('[data-role-node="dev"]').click();
  await f.getByRole("dialog", { name: "角色执行详情" }).waitFor();
  await centeredControls();
  assert(
    (await f.getByRole("dialog", { name: "角色执行详情" }).innerText()).includes(
      "objective、brief",
    ),
  );
  await page.keyboard.press("Escape");
  await f.getByRole("dialog").waitFor({ state: "detached" });
  await f.locator('[data-role-node="dev"]').click();
  const locateRecord = f
    .getByRole("dialog")
    .getByRole("button", { name: /定位执行卡片/ })
    .first();
  const recordTitle = (await locateRecord.getAttribute("aria-label")).split("：")[1];
  await locateRecord.click();
  const located = f.locator('[data-task-node][aria-current="true"]');
  await located.waitFor();
  assert((await located.getAttribute("aria-label")).startsWith(recordTitle + "，"));
  await f.locator('[data-task-node][aria-current="true"]:focus').waitFor();
  assert(await noOverflow());
  await f.getByRole("button", { name: "返回角色协作网络" }).click();
  const before = await f.locator(".network-canvas").getAttribute("style");
  await f.getByRole("button", { name: "放大网络" }).click();
  assert.notEqual(await f.locator(".network-canvas").getAttribute("style"), before);
  const beforePan = await f.locator(".network-canvas").getAttribute("style");
  const area = await f.locator(".network-viewport").boundingBox();
  await page.mouse.move(area.x + 20, area.y + 70);
  await page.mouse.down();
  await page.mouse.move(area.x + 100, area.y + 100);
  await page.mouse.up();
  assert.notEqual(
    await f.locator(".network-canvas").getAttribute("style"),
    beforePan,
    "background drag must move the camera",
  );
  await f.getByRole("button", { name: "适应窗口" }).click();
  await page.evaluate(() => {
    const s = window.__store.getState();
    window.__store.setState({
      sessions: s.sessions.map((s) => ({
        ...s,
        status: "thinking",
        messages: s.messages.map((m) => ({
          ...m,
          agentHealth: { state: "active", detail: "正在执行", idleMs: 0, at: Date.now() },
        })),
      })),
    });
  });
  const particles = f.locator(".network-atmosphere canvas");
  const particleFrame = () => particles.evaluate((canvas) => canvas.toDataURL());
  const assertParticleMotion = async () => {
    const first = await particleFrame();
    await page.waitForTimeout(180);
    assert.notEqual(await particleFrame(), first, "background particles drift between frames");
  };
  const assertParticlePause = async () => {
    await page.waitForTimeout(100);
    const first = await particleFrame();
    await page.waitForTimeout(180);
    assert.equal(await particleFrame(), first, "background particles stop changing");
  };
  await f.locator('[data-role-node="dev"][data-health="active"]').waitFor();
  await f.locator(".dispatch-packet").first().waitFor({ state: "attached" });
  await assertParticleMotion();
  await page.screenshot({ path: resolve(output, "team-console-running.png") });
  await f.getByRole("button", { name: "切换状态动效" }).click();
  assert.equal(await f.locator(".dispatch-packet").count(), 0);
  await assertParticlePause();
  await f.getByRole("button", { name: "切换状态动效" }).click();
  await page.evaluate(() => window.__setVisible(false));
  await page.waitForTimeout(100);
  assert.equal(await f.locator(".dispatch-packet").count(), 0, "hidden surface stops packets");
  await assertParticlePause();
  await page.evaluate(() => window.__setVisible(true));
  await f.locator(".dispatch-packet").first().waitFor({ state: "attached" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(80);
  assert.equal(await f.locator(".dispatch-packet").count(), 0);
  assert(await f.getByRole("button", { name: "切换状态动效" }).isDisabled());
  await assertParticlePause();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const phase = async (status, states, loop = false) =>
    page.evaluate(
      ({ status, states, loop }) => {
        const store = window.__store.getState();
        window.__store.setState({
          sessions: store.sessions.map((session) => ({
            ...session,
            execution: loop
              ? { kind: "loop", status: "active", nextRun: Date.now() + 30000 }
              : undefined,
            teamRun: {
              ...session.teamRun,
              status,
              tasks: session.teamRun.tasks.map((task) => ({
                ...task,
                status: states[task.phase] || "completed",
              })),
            },
          })),
        });
      },
      { status, states, loop },
    );
  await f.getByRole("button", { name: /执行进度/ }).click();
  const progress = f.getByRole("progressbar", { name: "协作进度" });
  await phase("active", { review: "running", deliver: "pending" });
  await f.locator(".run-state").filter({ hasText: "正在复核交付" }).waitFor();
  assert.equal(await progress.getAttribute("value"), "60");
  await phase("active", { deliver: "running" });
  await f.locator(".run-state").filter({ hasText: "正在交付结果" }).waitFor();
  assert.equal(await progress.getAttribute("value"), "80");
  await phase("active", {});
  await f.locator(".run-state").filter({ hasText: "正在确认后续阶段" }).waitFor();
  assert.equal(await progress.count(), 0);
  await phase("active", {}, true);
  await f.locator(".run-state").filter({ hasText: "等待下一轮" }).waitFor();
  assert.equal(await progress.getAttribute("value"), "100");
  await phase("complete", {});
  await f.locator(".run-state").filter({ hasText: "已完成" }).waitFor();
  assert.equal(await progress.getAttribute("value"), "100");
  await f.getByRole("button", { name: "收起顶部信息" }).click();
  await page.evaluate(() => {
    const s = window.__store.getState();
    window.__store.setState({
      sessions: s.sessions.map((s) => ({
        ...s,
        status: "completed",
        messages: s.messages.map((m) => ({
          ...m,
          status: "completed",
          finishedAt: Date.now(),
          agentHealth: undefined,
        })),
        teamRun: {
          ...s.teamRun,
          status: "complete",
          tasks: s.teamRun.tasks.map((t) => ({ ...t, status: "completed" })),
          review: {
            verdict: "pass",
            checks: [
              {
                requirementId: "normal",
                passed: true,
                evidence: "node --test 全部通过；独立重算 42",
              },
            ],
          },
          governance: {
            ...s.teamRun.governance,
            artifacts: [
              {
                path: "artifacts/sales.mjs",
                title: "销售工具源码",
                summary: "实际读取并测试",
                roleId: "dev",
              },
            ],
          },
        },
      })),
    });
  });
  await f.getByRole("button", { name: /交付结果/ }).click();
  await f.locator(".delivery-heading").filter({ hasText: "独立复核通过" }).waitFor();
  assert((await f.locator(".delivery-monitor").innerText()).includes("独立重算 42"));
  assert((await f.locator(".delivery-monitor").innerText()).includes("artifacts/sales.mjs"));
  assert.equal(await f.locator(".dispatch-packet").count(), 0);
  await assertParticleMotion();
  assert(await noOverflow());
  await page.screenshot({ path: resolve(output, "team-console-complete.png") });
  await f.locator('[data-role-node="dev"]').click();
  const drawer = f.getByRole("dialog", { name: "角色执行详情" });
  assert.ok(
    (await drawer.getByRole("region", { name: "角色交付成果" }).innerText()).includes(
      "销售工具源码",
    ),
  );
  assert.ok(
    (await drawer.getByRole("region", { name: "角色协作关系" }).innerText()).includes(
      "项目统筹 → 开发工程师",
    ),
  );
  await page.screenshot({ path: resolve(output, "team-console-role-details.png") });
  await drawer.getByRole("button", { name: "关闭详情" }).click();
  await f.getByRole("button", { name: /角色进度/ }).click();
  assert.equal(await f.locator(".dispatch-monitor>button").count(), 4);
  await f.getByRole("button", { name: /运行日志/ }).click();
  const separator = f.getByRole("separator", { name: "调整运行监控高度" });
  const deck = f.getByRole("region", { name: "运行监控" });
  const initialDeck = (await deck.boundingBox()).height;
  const handle = await separator.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 - 145, {
    steps: 12,
  });
  await page.mouse.up();
  assert.ok((await deck.boundingBox()).height >= initialDeck + 130);
  await separator.press("ArrowDown");
  assert.ok((await deck.boundingBox()).height < initialDeck + 145);
  await f.getByRole("button", { name: "展开三栏" }).click();
  const sections = ["运行日志", "角色进度", "交付结果"].map((name) =>
    deck.getByRole("region", { name, exact: true }),
  );
  const wide = await Promise.all(sections.map((section) => section.boundingBox()));
  assert.ok(wide.every((box, index) => index === 0 || box.x > wide[index - 1].x));
  assert.ok(wide.every((box) => box.y === wide[0].y));
  await page.screenshot({ path: resolve(output, "team-console-three-panes.png") });
  await page.setViewportSize({ width: 520, height: 630 });
  const narrow = await Promise.all(sections.map((section) => section.boundingBox()));
  assert.equal(narrow[0].x, narrow[1].x);
  assert.ok(narrow[2].y > narrow[1].y);
  assert(await noOverflow());
  await sections[2].scrollIntoViewIfNeeded();
  await f.getByRole("button", { name: "切回单栏" }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await separator.dblclick();
  assert.equal((await deck.boundingBox()).height, initialDeck);
  await f.getByRole("button", { name: "适应窗口" }).click();
  await f.locator('[data-role-node="dev"]').hover();
  assert.ok((await f.locator(".edge-route.is-connected").count()) > 0);
  assert.equal(await f.locator("[data-coordinator=true]").count(), 1);
  for (const [width, height] of [
    [1920, 1080],
    [1440, 900],
    [1024, 768],
    [768, 700],
    [375, 700],
    [720, 420],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(80);
    assert(await noOverflow(), "page overflow at " + width + "x" + height);
    await centeredControls();
    await f.getByRole("button", { name: /参与角色/ }).click();
    assert(await noOverflow());
    await f.getByRole("button", { name: "收起顶部信息" }).click();
    await page.screenshot({ path: resolve(output, "team-console-" + width + ".png") });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    const s = window.__store.getState();
    window.__store.setState({
      sessions: s.sessions.map((s) => ({
        ...s,
        teamRun: {
          ...s.teamRun,
          tasks: Array.from({ length: 48 }, (_, i) => ({
            id: "bulk-" + i,
            roleId: ["lead", "dev", "writer", "qa"][i % 4],
            title: "大型流程任务 " + (i + 1),
            phase: "work",
            status: i < 20 ? "completed" : "pending",
            dependsOn: i >= 4 ? ["bulk-" + (i - 4)] : [],
            contextSources: ["brief"],
          })),
        },
      })),
    });
  });
  await f.locator('[data-role-node="qa"]').waitFor();
  assert.equal(await f.locator("[data-role-node]").count(), 4);
  await f.getByRole("button", { name: "适应窗口" }).click();
  assert(await noOverflow());
  await f.getByRole("button", { name: "定位当前角色" }).click();
  await f.locator('[data-role-node="qa"]').click();
  await f.getByRole("dialog").waitFor();
  assert.ok((await f.getByRole("dialog").innerText()).includes("大型流程任务 48"));
  await f.getByRole("button", { name: "关闭详情" }).click();
  await page.screenshot({ path: resolve(output, "team-console-large.png") });
  await page.evaluate(() => window.__store.setState({ activeSession: "none" }));
  await f
    .getByText(
      "开启角色模式并交代目标，这里会显示总调度的实际派工、任务依赖、执行进度和验收结果。",
      { exact: true },
    )
    .waitFor();
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "production plugin host and permission-scoped snapshot",
          "fixed viewport: 375/768/1024/1440/1920 and short window without page scroll",
          "collapsed header roles/context/progress and expandable faults",
          "curved fork/join with truthful running/paused/complete effects",
          "zoom, pan, fit, focus and 48 tasks stay grouped by four roles",
          "native dialog keyboard dismissal and precise task context",
          "background particles drift during and after runs; pause, hidden surface and reduced motion stop them",
          "pointer and keyboard resizing with reset; responsive three-pane monitor; highlighted task dependencies",
          "icon buttons, modal close and zoom percentage centered on both axes",
          "delivery evidence and live completion",
          "unused/private data omitted; session isolation",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log("PASS team console browser");
} catch (error) {
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify({ passed: false, error: String(error), errors }, null, 2),
  );
  await page.screenshot({ path: resolve(output, "failure.png") });
  throw error;
} finally {
  await browser.close();
  server.close();
}
