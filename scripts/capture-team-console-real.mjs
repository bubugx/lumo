// Render a completed real-model acceptance run through the production plugin
// host. The screenshot contains that run's actual task and review records.
import { build } from "./lib/build-frontend.mjs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/team-console-real");
await mkdir(output, { recursive: true });
const report = JSON.parse(
  await readFile(process.argv[2] || "work/team-development-efficient-2026-11-23/result.json"),
);
assert(report.passed);
const session = report.sessions[0],
  ids = session.teamRun.availableRoleIds;
const roles = ids.map((id) => ({
  id,
  name:
    session.messages.find((m) => m.roleId === id)?.name ||
    { writer: "交付文档作者", designer: "视觉设计师" }[id] ||
    id,
  color: "#83aaad",
}));
const manifest = JSON.parse(await readFile("plugins/team-console/lumo.plugin.json")),
  plugin = {
    id: manifest.id,
    manifest,
    enabled: true,
    panelHtml: await readFile("plugins/team-console/panel.html", "utf8"),
    script: await readFile("plugins/team-console/index.js", "utf8"),
  };
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `import React from'react';import{createRoot}from'react-dom/client';import{create}from'zustand';import{PluginHost}from'./apps/desktop/src/components/PluginHost';window.__store=create(()=>({...${JSON.stringify({ roles, sessions: [session], activeSession: session.id, plugins: [plugin] })},save:async()=>{},notify:()=>{}}));createRoot(document.getElementById('root')).render(<PluginHost plugin={window.__store.getState().plugins[0]}/>);`,
  },
  bundle: true,
  format: "iife",
  outfile: resolve(output, "host.js"),
  plugins: [
    {
      name: "store",
      setup(b) {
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
      '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="qa"><style>html,body,#root,.plugin-runtime-container,iframe{width:100%;height:100%;margin:0;border:0}.plugin-runtime-loading{display:none}</style><div id="root"></div><script src="/host.js"></script>',
    );
  } else {
    res.setHeader("content-type", "text/javascript");
    res.end(await readFile(resolve(output, "host.js")));
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1800, height: 1180 } });
  await page.goto("http://127.0.0.1:" + server.address().port);
  const f = page.frameLocator("iframe");
  await f.getByRole("heading", { name: "团队执行台", exact: true }).waitFor();
  assert.equal(await f.locator("[data-task-node]").count(), session.teamRun.tasks.length);
  assert.equal(await f.locator("[data-agent-source]").count(), session.teamRun.memberIds.length);
  await f.getByRole("button", { name: "适应宽度", exact: true }).click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(output, "actual-development-team.png"), fullPage: true });
  await f.getByRole("button", { name: "验收交付", exact: true }).click();
  await f.getByText("独立复核通过", { exact: true }).waitFor();
  await page.screenshot({
    path: resolve(output, "actual-development-acceptance.png"),
    fullPage: true,
  });
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        source: process.argv[2] || "work/team-development-efficient-2026-11-23/result.json",
        actualTasks: session.teamRun.tasks.length,
        actualParticipants: session.teamRun.memberIds.length,
        review: session.teamRun.review.verdict,
      },
      null,
      2,
    ),
  );
  console.log("PASS real development console capture");
} finally {
  await browser.close();
  server.close();
}
