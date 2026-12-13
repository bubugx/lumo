import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const out = resolve("work/office-qa");
await mkdir(out, { recursive: true });
const roles = ["产品负责人", "开发工程师", "质量工程师", "设计师"].map((name, i) => ({
  id: "r" + i,
  name,
  color: "#aaa",
  identity: "PRIVATE ROLE PROMPT",
  profileId: "private",
}));
const tasks = roles.map((r, i) => ({
  id: "t" + i,
  roleId: r.id,
  title: ["拆解产品目标", "实现任务界面", "验证协作结果", "设计交互方案"][i],
  phase: i === 0 ? "plan" : i === 2 ? "review" : "work",
  status: i === 0 ? "completed" : i === 1 ? "running" : "pending",
  instruction: "核对验收条件",
  contextSources: ["objective", "outcome:0"],
  dependsOn: i === 2 ? ["t1", "t3"] : i ? ["t0"] : [],
  handoffFrom: i ? ["t0"] : [],
  access: "read",
  paths: [],
}));
tasks.push({
  id: "t4",
  roleId: "r0",
  title: "整合验收并交付",
  phase: "deliver",
  status: "pending",
  dependsOn: ["t2"],
  handoffFrom: ["t2"],
  contextSources: [],
  access: "read",
  paths: [],
});
const timeline = tasks
  .flatMap((t, i) => [
    { ...t, id: "f" + i, taskId: t.id, at: Date.now() - 10000 + i * 1000 },
    ...(i === 0
      ? [{ ...t, id: "start", taskId: t.id, status: "running", at: Date.now() - 15000 }]
      : []),
  ])
  .sort((a, b) => a.at - b.at);
roles.push({
  id: "idle-specialist",
  name: "未调用的专家",
  color: "#aaa",
  identity: "PRIVATE IDLE",
});
const session = {
  id: "office-qa",
  name: "一起搭建温暖的协作空间",
  mode: "team",
  roleIds: [],
  messages: [
    {
      id: "m",
      name: "产品负责人",
      role: "assistant",
      roleId: "r0",
      teamRunId: "run",
      teamTaskId: "t0",
      time: Date.now() - 13000,
      finishedAt: Date.now() - 11000,
      blocks: [
        { type: "text", id: "text", text: "请 @开发工程师：实现办公室的执行回放。" },
        { type: "thought", id: "secret", text: "PRIVATE THOUGHT" },
      ],
    },
  ],
  teamRun: {
    id: "run",
    selectionMode: "auto",
    availableRoleIds: roles.map((r) => r.id),
    memberIds: roles.slice(0, 4).map((r) => r.id),
    context: { policy: "task-isolated-recall", records: 9 },
    coordinatorId: "r0",
    governance: {
      kind: "development",
      complexity: "complex",
      brief: "为团队制作实时任务界面，各角色共享验收口径。实现保留交接和上下文来源。",
      reason: "按界面开发、交互设计和质量复核能力分工；总调度统一整合。",
      reviewerId: "r2",
      artifacts: [],
      finalArtifacts: [],
    },
    status: "active",
    userMessageId: "u",
    tasks,
    timeline,
  },
  status: "idle",
  created: 1,
};
await writeFile(resolve(out, "fixture.json"), JSON.stringify({ roles, session }));
const manifest = JSON.parse(await readFile("plugins/office/lumo.plugin.json"));
const plugin = {
  id: manifest.id,
  manifest,
  enabled: true,
  panelHtml: await readFile("plugins/office/panel.html", "utf8"),
  script: await readFile("plugins/office/index.js", "utf8"),
};
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from 'react';import{createRoot}from'react-dom/client';import{PluginHost}from'./apps/desktop/src/components/PluginHost';import{create}from'zustand';window.__store=create(()=>({...${JSON.stringify({ roles, sessions: [session], activeSession: session.id, plugins: [plugin], page: "workbench" })},save:async()=>{},notify:()=>{}}));createRoot(document.getElementById('root')).render(<PluginHost plugin={window.__store.getState().plugins[0]}/>);`,
  },
  bundle: true,
  format: "iife",
  outfile: resolve(out, "host.js"),
  plugins: [
    {
      name: "store",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: "qa-store", namespace: "qa" }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=(s)=>window.__store(s);useHub.getState=()=>window.__store.getState();useHub.subscribe=(...a)=>window.__store.subscribe(...a);",
          loader: "js",
        }));
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/") {
      res.setHeader("content-type", "text/html");
      res.end(
        '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="qa"><style>html,body,#root,.plugin-runtime-container,iframe{width:100%;height:100%;border:0;margin:0}.plugin-runtime-loading{display:none}</style><div id="root"></div><script src="/host.js"></script>',
      );
    } else {
      res.setHeader("content-type", "text/javascript");
      res.end(await readFile(resolve(out, "host.js")));
    }
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  headless: true,
  channel: "chrome",
  args: [
    "--enable-webgl",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 1050 } }),
  errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  const f = page.frameLocator("iframe");
  await f.getByRole("heading", { name: "协作办公室", exact: true }).waitFor();
  await f.locator("canvas").waitFor();
  await page.waitForTimeout(1800);
  await page.screenshot({ path: resolve(out, "office-light.png") });
  assert.equal(
    await f
      .locator("canvas")
      .evaluate((c) => c.clientHeight >= innerHeight - 2 && c.clientWidth >= innerWidth - 2),
    true,
  );
  await f.getByRole("button", { name: "查看任务分工" }).click();
  await f.getByRole("region", { name: "角色任务分工" }).waitFor();
  assert.ok(
    (await f.getByRole("region", { name: "角色任务分工" }).innerText()).includes("实现任务界面"),
  );
  assert.ok(
    (await f.getByRole("region", { name: "角色任务分工" }).innerText()).includes(
      "总调度 · 产品负责人",
    ),
  );
  await f.getByText("选人与分工依据", { exact: true }).click();
  await f.getByText("全局工作简报", { exact: true }).click();
  assert.equal(await f.locator("[data-task-node]").count(), 5);
  assert.equal(await f.locator(".pipeline-edge").count(), 5);
  assert.equal(await f.locator('.pipeline-edge[data-from="t1"][data-to="t2"]').count(), 1);
  assert.equal(await f.locator('.pipeline-edge[data-from="t3"][data-to="t2"]').count(), 1);
  assert.ok((await f.locator('[data-task-node="t1"]').innerText()).includes("执行耗时"));
  const beforeTime = await f.locator('[data-task-node="t1"] .node-duration').innerText();
  await page.waitForTimeout(1200);
  assert.notEqual(await f.locator('[data-task-node="t1"] .node-duration').innerText(), beforeTime);
  await page.waitForTimeout(400);
  assert.equal(
    await f.getByRole("region", { name: "角色任务分工" }).evaluate((e) => {
      const r = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 24));
    }),
    true,
    "task board must be visible above the 3D scene",
  );
  await f.getByRole("button", { name: "适应宽度", exact: true }).click();
  assert.equal(
    await f.locator(".pipeline-scroll").evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
    true,
    "fit must show the complete horizontal pipeline",
  );
  await f.getByRole("button", { name: "100%", exact: true }).waitFor();
  await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(out, "office-assignments.png") });
  await f.getByRole("button", { name: "100%", exact: true }).click();
  await f
    .getByRole("region", { name: "角色任务分工" })
    .getByRole("button")
    .filter({ hasText: "实现任务界面" })
    .click();
  await f.getByRole("region", { name: "员工执行详情" }).waitFor();
  await f.getByText("任务上下文 · 2 项来源", { exact: true }).click();
  await page.waitForTimeout(400);
  assert.ok(
    (await f.getByRole("region", { name: "员工执行详情" }).innerText()).includes(
      "原始目标 · 角色交接 1",
    ),
  );
  await page.screenshot({ path: resolve(out, "office-context.png") });
  await f.getByRole("button", { name: "关闭员工详情" }).click();
  assert.equal(
    await f.locator('[data-employee="idle-specialist"]').count(),
    0,
    "unused library roles must not appear as participants",
  );
  const canvas = f.locator("canvas");
  const before = await canvas.screenshot();
  await page.waitForTimeout(900);
  assert.notDeepEqual(await canvas.screenshot(), before, "employees should animate");
  await f.getByRole("button", { name: "切换角色动作" }).click();
  await page.waitForTimeout(1200);
  const frozen = await canvas.screenshot();
  await page.waitForTimeout(400);
  assert.deepEqual(await canvas.screenshot(), frozen, "paused scene should stay still");
  await page.mouse.move(550, 650);
  await page.mouse.down();
  await page.mouse.move(760, 590, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  assert.notDeepEqual(await canvas.screenshot(), frozen, "drag should orbit camera");
  await f.getByRole("button", { name: "还原视角" }).click();
  await page.waitForTimeout(500);
  // Pick a rendered employee directly, without using the roster.
  let picked = false;
  for (let y = 280; y < 700 && !picked; y += 24)
    for (let x = 300; x < 1050 && !picked; x += 24) {
      await page.mouse.move(x, y);
      if (await f.locator("body").evaluate((b) => b.style.cursor === "pointer")) {
        await page.mouse.click(x, y);
        picked = true;
      }
    }
  assert.ok(picked, "raycast must find a 3D employee");
  await f.getByRole("region", { name: "员工执行详情" }).waitFor();
  assert.equal(await f.getByRole("button", { name: "关闭员工详情" }).locator("svg").count(), 1);
  await page.waitForTimeout(350);
  await page.screenshot({ path: resolve(out, "office-drawer.png") });
  await f.getByRole("button", { name: "关闭员工详情" }).click();
  assert.equal(await f.getByRole("region", { name: "办公室员工" }).count(), 0);
  await f.getByRole("button", { name: "展开成员列表" }).click();
  await f.getByRole("button", { name: /开发工程师/ }).click();
  await f.getByRole("region", { name: "员工执行详情" }).waitFor();
  assert.ok(
    (await f.getByRole("region", { name: "员工执行详情" }).innerText()).includes("实现任务界面"),
  );
  await f.getByRole("button", { name: "关闭员工详情" }).click();
  await f.getByRole("button", { name: "播放回放" }).evaluate((b) => b.click());
  await f.getByRole("button", { name: "暂停回放" }).waitFor({ timeout: 3000 });
  await f.getByRole("button", { name: "暂停回放" }).evaluate((b) => b.click());
  await f.getByRole("button", { name: "展开回放时间轴" }).click();
  await f.getByRole("combobox", { name: "回放速度" }).click();
  await f.getByRole("option", { name: "2×", exact: true }).click();
  assert.ok((await f.getByRole("combobox", { name: "回放速度" }).innerText()).includes("2×"));
  await f.getByRole("slider", { name: "回放进度" }).fill("0");
  await f.getByText("历史回放", { exact: true }).waitFor();
  await f.getByRole("button", { name: "查看任务分工" }).click();
  assert.equal(await f.locator("[data-task-node]").count(), 1);
  assert.ok((await f.locator("[data-task-node]").innerText()).includes("0秒"));
  await page.screenshot({ path: resolve(out, "office-pipeline-replay.png") });
  await f.getByRole("button", { name: "查看任务分工" }).click();
  await f.getByRole("button", { name: "回到实时" }).click();
  await f.getByText("协作中", { exact: true }).waitFor();
  await page.evaluate(() => {
    const s = window.__store.getState();
    window.__store.setState({
      sessions: s.sessions.map((s) => ({ ...s, name: "实时更新后的会话" })),
    });
  });
  await f.getByText(/实时更新后的会话/).waitFor();

  await f.getByRole("button", { name: "切换角色动作" }).click();
  await page.evaluate(() => {
    const s = window.__store.getState();
    window.__store.setState({
      sessions: s.sessions.map((session) => ({
        ...session,
        teamRun: {
          ...session.teamRun,
          tasks: session.teamRun.tasks.map((t) =>
            t.roleId === "r1" ? { ...t, phase: "coordinate" } : t,
          ),
        },
      })),
    });
  });
  await f
    .locator('[data-employee="r1"][data-zone="meeting"][data-moving="false"]')
    .waitFor({ state: "attached", timeout: 45000 });
  await page.screenshot({ path: resolve(out, "office-discussion.png") });
  await page.evaluate(() => {
    const s = window.__store.getState();
    window.__store.setState({
      sessions: s.sessions.map((session) => ({
        ...session,
        teamRun: {
          ...session.teamRun,
          tasks: session.teamRun.tasks.map((t) =>
            t.roleId === "r1" ? { ...t, phase: "work" } : t,
          ),
        },
      })),
    });
  });
  await f
    .locator('[data-employee="r1"][data-zone="desk"][data-moving="false"]')
    .waitFor({ state: "attached", timeout: 45000 });
  await page.screenshot({ path: resolve(out, "office-working.png") });

  // Dispatch and completion arrive in one host update. Neither may interrupt the other's visit.
  await f
    .locator('[data-employee="r0"][data-zone="sofa"][data-moving="false"]')
    .waitFor({ state: "attached" });
  await page.evaluate(() => {
    const s = window.__store.getState();
    window.__store.setState({
      sessions: s.sessions.map((session) => ({
        ...session,
        teamRun: {
          ...session.teamRun,
          tasks: session.teamRun.tasks.map((t) =>
            t.roleId === "r1" ? { ...t, status: "completed" } : t,
          ),
          timeline: [
            ...session.teamRun.timeline,
            {
              id: "receive-new",
              taskId: "t1",
              roleId: "r1",
              status: "running",
              phase: "work",
              title: "领取开发任务",
              at: Date.now(),
            },
            {
              id: "deliver-new",
              taskId: "t1",
              roleId: "r1",
              status: "completed",
              phase: "work",
              title: "提交开发结果",
              at: Date.now() + 1,
            },
          ],
        },
      })),
    });
  });
  const reception = f.locator('[data-employee="r1"][data-zone="reception"][data-moving="false"]');
  await reception.filter({ hasText: "领取任务" }).waitFor({ state: "attached", timeout: 45000 });
  await page.screenshot({ path: resolve(out, "office-receive.png") });
  await reception
    .filter({ hasText: "提交交付内容" })
    .waitFor({ state: "attached", timeout: 45000 });
  await page.screenshot({ path: resolve(out, "office-delivery.png") });
  await f
    .locator('[data-employee="r1"][data-zone="desk"][data-moving="false"]')
    .waitFor({ state: "attached", timeout: 45000 });

  // Playback must hold the current event until its trip and interaction have finished.
  await f.getByRole("combobox", { name: "回放速度" }).click();
  await f.getByRole("option", { name: "4×", exact: true }).click();
  const progress = f.getByRole("slider", { name: "回放进度" }),
    receiveIndex = Number(await progress.getAttribute("max")) - 1;
  await progress.fill(String(receiveIndex));
  await f.getByText("历史回放", { exact: true }).waitFor();
  await f.getByRole("button", { name: "播放回放" }).evaluate((b) => b.click());
  await reception.filter({ hasText: "领取任务" }).waitFor({ state: "attached", timeout: 45000 });
  assert.equal(
    await progress.inputValue(),
    String(receiveIndex),
    "playback advanced before employee arrived",
  );
  await page.screenshot({ path: resolve(out, "office-playback-arrival.png") });
  await f.getByRole("button", { name: "暂停回放" }).evaluate((b) => b.click());
  await f.getByRole("button", { name: "回到实时" }).click();
  await f.getByRole("button", { name: "查看任务分工" }).click();
  for (const width of [375, 550, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.waitForTimeout(200);
    assert.equal(await f.locator("body").evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true);
    await page.screenshot({ path: resolve(out, "office-" + width + ".png") });
  }
  await page.evaluate(() => {
    for (const [k, v] of Object.entries({
      "--surface": "#252526",
      "--soft": "#303032",
      "--text": "#eee9e1",
      "--muted": "#c4b9a8",
      "--border": "#4b4742",
    }))
      document.documentElement.style.setProperty(k, v);
    document.documentElement.dataset.theme = "dark";
    window.dispatchEvent(new Event("lumo:theme-change"));
  });
  await f.locator("body").evaluate(
    () =>
      new Promise((resolve, reject) => {
        let n = 0;
        const timer = setInterval(() => {
          if (
            getComputedStyle(document.documentElement).getPropertyValue("--surface").trim() ===
            "#252526"
          ) {
            clearInterval(timer);
            resolve();
          } else if (++n > 50) {
            clearInterval(timer);
            reject(Error("Dark theme not synchronized"));
          }
        }, 30);
      }),
  );
  await page.screenshot({ path: resolve(out, "office-dark.png") });
  await page.evaluate(() => {
    const s = window.__store.getState();
    window.__store.setState({ activeSession: "none" });
  });
  await f.getByRole("heading", { name: "办公室等你开工" }).waitFor();
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "connected dependency pipeline with fork/join, live execution times and replay cutoff; dispatch context sources",
          "full window WebGL office",
          "distinct employees animate, freeze and support direct picking",
          "drag to orbit camera",
          "collapsed roster and side drawer",
          "3D employee picking and member details",
          "actual arrival at discussion and desk",
          "leader seated on sofa, queued collection and delivery reach reception",
          "playback waits for physical arrival before advancing; pause seek live",
          "session update and isolation",
          "375/550/1440 layouts",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log("PASS office plugin browser UI");
} catch (e) {
  await page.screenshot({ path: resolve(out, "failure.png") });
  await writeFile(
    resolve(out, "failure.json"),
    JSON.stringify({
      error: String(e.stack),
      errors,
      frames: await Promise.all(
        page.frames().map((f) =>
          f
            .locator("body")
            .innerText()
            .catch(() => ""),
        ),
      ),
    }),
  );
  throw e;
} finally {
  await browser.close();
  server.close();
}
