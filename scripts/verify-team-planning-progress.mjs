import { build, preview } from "vite";
import { writeFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve(process.env.LUMO_QA_OUTPUT || "work/team-planning-progress-2026-11-15");
await mkdir(output, { recursive: true });
const source = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MessageHistory } from './components/MessageHistory';
import { TeamProgress } from './components/TeamProgress';
import { useHub } from './lib/store';
import './theme.less';
import './styles.less';

const now = Date.now();
const role = { id: 'reviewer', name: '设计评审专家', agentId: 'qa', profileId: '', identity: '验证设计' };
const user = {
  id: 'u', role: 'user', name: '你', time: now,
  blocks: [{ id: 'request', type: 'text', text: '请评审当前设计。' }],
};
const reply = {
  id: 'review', role: 'assistant', roleId: role.id, name: role.name, agentId: role.agentId,
  roleExecution: { configurationVersion: 1, assignment: 'specified' },
  teamRunId: 'team', teamTaskId: 'review', teamTaskTitle: '处理当前指派',
  time: now + 1, status: 'thinking', agentReadyAt: now + 1, blocks: [],
};
const task = {
  id: 'review', roleId: role.id, phase: 'work', title: reply.teamTaskTitle,
  access: 'read', paths: [], dependsOn: [], status: 'running',
};
const run = { id: 'team', userMessageId: user.id, coordinatorId: role.id, status: 'active', tasks: [task] };
const session = {
  id: 's', name: '协作验证', agentId: 'qa', profileId: '', workspaceId: '',
  mode: 'team', status: 'thinking', roleIds: [role.id], nativeIds: {}, created: now, teamRun: run,
};
const root = createRoot(document.getElementById('root'));
const update = (messages) => {
  const current = { ...session, messages };
  useHub.setState({
    ready: true, activeSession: session.id, sessions: [current], roles: [role],
    agents: [{ id: role.agentId, name: '验收 Agent' }],
  });
  root.render(<main style={{ maxWidth: 940, margin: '32px auto' }}>
    <MessageHistory session={current} onReference={() => {}} />
    <TeamProgress session={current} />
  </main>);
};
window.qa = {
  connect: () => update([user, reply]),
  stream: () => update([user, {
    ...reply, blocks: [{
      id: 'first-text', type: 'text',
      text: '已核对设计范围。<lumo-team>' + JSON.stringify({ tasks: [{ instruction: 'PRIVATE' }] }),
    }],
  }]),
  showNamedTask: () => update([user, { ...reply, teamTaskTitle: '检查首次打开的布局' }]),
};
update([user]);`;
const root = resolve("apps/desktop");
const options = {
  root,
  configFile: resolve(root, "vite.config.ts"),
  build: { outDir: resolve(output, "dist"), emptyOutDir: true },
  logLevel: "warn",
};
await build({
  ...options,
  plugins: [
    {
      name: "role-waiting-fixture",
      enforce: "pre",
      transform(_, id) {
        if (id === resolve(root, "src/main.tsx")) return source;
      },
    },
  ],
});
const { httpServer } = await preview({ ...options, preview: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1100, height: 550 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + httpServer.address().port);
  const progress = page.locator(".team-progress-bar");
  await progress.getByText("1 项执行中", { exact: true }).waitFor();
  await progress.getByRole("button", { name: "暂停协作", exact: true }).waitFor();
  const redundant = page.locator(".team-preparation, .team-live-status");
  assert.equal(await redundant.count(), 0);

  await page.evaluate(() => window.qa.connect());
  const roleReply = page.locator("#message-review");
  const heading = roleReply.locator(".message-heading");
  await heading.getByText("设计评审专家", { exact: true }).waitFor();
  await heading.getByText("验收 Agent", { exact: true }).waitFor();
  await heading.locator("time").waitFor();
  assert.doesNotMatch(await heading.innerText(), /按指定角色执行|处理当前指派/);
  await roleReply.getByText("Agent 已连接，等待模型首段回复…", { exact: true }).waitFor();
  await roleReply.getByText("正在工作", { exact: true }).waitFor();
  const dots = roleReply.locator(".thinking-dots");
  await dots.waitFor();
  assert.equal(await dots.getAttribute("aria-label"), "正在等待 Agent 输出");
  assert.equal(await redundant.count(), 0);
  assert.doesNotMatch(await roleReply.innerText(), /执行输出会实时显示在这里/);
  await page.screenshot({ path: resolve(output, "waiting-for-provider.png") });

  await page.evaluate(() => window.qa.stream());
  await roleReply.getByText("已核对设计范围。", { exact: true }).waitFor();
  assert.equal(await roleReply.locator(".thinking-dots, .execution-current").count(), 0);
  assert.doesNotMatch(await roleReply.innerText(), /PRIVATE|lumo-team/);
  await page.screenshot({ path: resolve(output, "planning-progress.png") });

  await page.evaluate(() => window.qa.showNamedTask());
  await heading.getByText("检查首次打开的布局", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "team progress and pause control are visible before the first role turn",
          "connected role shows its inline status without the redundant explanation or card",
          "role heading omits assignment labels and displays named tasks",
          "first reply streams in place without exposing planning instructions",
        ],
      },
      null,
      2,
    ),
  );
  console.log("PASS role waiting UI, live reply and team progress");
} finally {
  await browser?.close();
  httpServer.close();
}
