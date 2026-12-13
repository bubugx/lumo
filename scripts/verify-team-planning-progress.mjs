import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/team-planning-progress-2026-11-15");
await mkdir(output, { recursive: true });
const source = [
  "import React from 'react';import{createRoot}from'react-dom/client';import{TeamProgress}from'./apps/desktop/src/components/TeamProgress';import'./apps/desktop/src/theme.less';import'./apps/desktop/src/styles.less';",
  "const now=Date.now();window.fixture={roles:[{id:'lead',name:'产品战略负责人'}],controlTeam:async()=>{}};",
  "const text='范围已确认。<lumo-team>'+JSON.stringify({requirements:[{id:'r',taskIds:['a','b']}],tasks:[{id:'a',instruction:'PRIVATE'},{id:'b',instruction:'PRIVATE'}]}).slice(0,-1);",
  "const session={id:'s',name:'协作验证',mode:'team',status:'thinking',roleIds:['lead'],messages:[{id:'m',role:'assistant',roleId:'lead',teamRunId:'team',teamTaskId:'plan',time:now-70000,agentReadyAt:now-69000,agentLastOutputAt:now,agentVisibleProgressAt:now-42000,blocks:[{id:'t',type:'text',text}]}],teamRun:{id:'team',coordinatorId:'lead',status:'active',tasks:[{id:'plan',roleId:'lead',phase:'plan',title:'整理需求与分工',access:'read',paths:[],dependsOn:[],status:'running'}]}};",
  "session.teamRun.userMessageId='u';session.messages.push({id:'u',role:'user',blocks:[]});const root=createRoot(document.getElementById('root'));const render=()=>root.render(<div style={{maxWidth:940,margin:'48px auto',padding:24,border:'1px solid var(--border)',borderRadius:12}}><TeamProgress session={session}/></div>);window.qa={session,render};render();",
].join("\n");
await build({
  stdin: { contents: source, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true,
  format: "iife",
  outfile: resolve(output, "ui.js"),
  plugins: [
    {
      name: "fixture-store",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({
          path: "fixture-store",
          namespace: "fixture",
        }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents:
            "export const useHub=select=>select(window.fixture);useHub.getState=()=>window.fixture;",
          loader: "js",
        }));
      },
    },
  ],
});
await writeFile(
  resolve(output, "index.html"),
  '<html><head><meta charset="UTF-8"><link rel="stylesheet" href="ui.css"></head><body><div id="root"></div><script src="ui.js"></script></body></html>',
);
const server = createServer(async (req, res) => {
  const name = req.url === "/" ? "index.html" : req.url.slice(1);
  if (!["index.html", "ui.js", "ui.css"].includes(name)) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader(
    "Content-Type",
    { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" }[extname(name)],
  );
  res.end(await readFile(resolve(output, name)));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 400 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByText("正在生成可执行分工", { exact: false }).waitFor();
  const text = await page.locator(".team-live-status").innerText();
  assert.ok(text.includes("2 项分工 · 1 项验收要求"));
  assert.match(text, /距上次可见进展 4\d 秒/);
  assert.ok(!text.includes("PRIVATE"));
  await page.screenshot({ path: resolve(output, "planning-progress.png") });
  await page.evaluate(() => {
    window.qa.session.messages[0].agentLastOutputAt = Date.now() - 20000;
    window.qa.render();
  });
  await page.getByText("等待 Agent 继续输出或结束本轮", { exact: false }).waitFor();
  await page.screenshot({ path: resolve(output, "waiting-for-provider.png") });
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "real TeamProgress renders control metadata without exposing instructions",
          "hidden output does not reset visible progress clock",
          "stale output displays waiting instead of claiming dispatch",
        ],
        text,
      },
      null,
      2,
    ),
  );
  console.log("PASS real TeamProgress UI");
} finally {
  await browser.close();
  server.close();
}
