import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/team-output-ui-2026-11-25");
await mkdir(output, { recursive: true });
const source = `import React from'react';import{createRoot}from'react-dom/client';import{useHub}from'./apps/desktop/src/lib/store';import{MessageView}from'./apps/desktop/src/components/Message';import{TeamProgress}from'./apps/desktop/src/components/TeamProgress';import{TaskTray}from'./apps/desktop/src/components/TaskTray';import{RichEditor}from'./apps/desktop/src/components/RichEditor';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const raw='<lumo-plan>'+JSON.stringify({workflow:{kind:'development'},requirements:[{id:'r',description:'PRIVATE_REQUIREMENT'}],tasks:[{id:'build',instruction:'PRIVATE_INSTRUCTION'}]})+'</lumo-plan>';
const m={id:'m',role:'assistant',name:'产品负责人',roleId:'lead',runId:'r',teamRunId:'team',time:Date.now()-20000,status:'completed',finishedAt:Date.now(),blocks:[{id:'a',type:'text',text:'已按目标安排实现与验证。\\n'+raw.slice(0,20)},{id:'b',type:'text',text:raw.slice(20)+'\\n现在自动进入员工执行。'}]};
const waiting={id:'waiting',role:'assistant',name:'Agent',runId:'silent',time:Date.now()-2000,status:'thinking',blocks:[]};
const session={id:'s',name:'协作回归',mode:'team',agentId:'qa',profileId:'',workspaceId:'',roleIds:[],nativeIds:{},created:1,status:'thinking',messages:[{id:'u',role:'user',name:'你',time:1,blocks:[{id:'q',type:'text',text:'@team 完成一个实际任务'}]},m,waiting],queuedMessages:[{id:'pending',role:'user',name:'你',time:Date.now(),blocks:[{id:'p',type:'text',text:'请保留原任务，再补充一项要求'}],queuePending:true}],teamRun:{id:'team',userMessageId:'u',status:'waiting',coordinatorId:'lead',tasks:Array.from({length:6},(_,i)=>({id:'plan-'+i,phase:'plan',title:'整理需求与分工',roleId:'lead',status:'completed',dependsOn:[],access:'read',paths:[]}))}};
window.__queueCalls=[];useHub.setState({sendQueued:async(...args)=>{window.__queueCalls.push(args)},ready:true,roles:[{id:'lead',name:'产品负责人',agentId:'qa',profileId:'',identity:'协调团队'}],agents:[],sessions:[session],activeSession:'s',plugins:[]});
createRoot(document.getElementById('root')).render(<main style={{maxWidth:960,margin:'32px auto',padding:24}}><h2>输出与执行状态</h2><MessageView message={m} sessionId="s"/><MessageView message={waiting} sessionId="s"/><TeamProgress session={session}/><TaskTray session={session}/><TaskTray session={{...session,id:"paused",queuePaused:true,queueDetail:"任务与会话消息的关联未通过校验。任务已暂停并保留，请检查结果后继续。".repeat(5),queuedMessages:[{id:"paused-job",role:"user",name:"你",time:1,blocks:[{id:"paused-text",type:"text",text:"后续任务，保持原有顺序"}]}]}}/><div style={{border:'1px solid #ccc',padding:16,marginTop:20}}><RichEditor value="" onChange={()=>{}} onSubmit={()=>{}} onFiles={()=>{}} resources={[{id:'team:auto',name:'team',kind:'team',description:'启动团队协作，自动分配已有角色'}]}/></div></main>);`;
await build({
  stdin: { contents: source, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true,
  format: "iife",
  outfile: resolve(output, "ui.js"),
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
});
await writeFile(
  resolve(output, "index.html"),
  '<html lang="zh"><meta charset="utf-8"><link rel="stylesheet" href="/ui.css"><body><div id="root"></div><script src="/ui.js"></script></body></html>',
);
const server = createServer(async (req, res) => {
  const file = req.url === "/" ? "index.html" : req.url.slice(1);
  if (!["index.html", "ui.js", "ui.css"].includes(file)) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader(
    "content-type",
    { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)],
  );
  res.end(await readFile(resolve(output, file)));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByText("现在自动进入员工执行。", { exact: false }).waitFor();
  const body = await page.locator("body").innerText();
  assert(!body.includes("PRIVATE_") && !body.includes("lumo-plan"));
  assert(body.includes("尚未派工"));
  assert(body.includes("正在入队"));
  assert(body.includes("正在连接 Agent"));
  assert(!body.includes("6 / 6"));
  await page.screenshot({ path: resolve(output, "output-and-queue.png"), fullPage: true });
  await page.getByRole("button", { name: "继续队列", exact: true }).click();
  assert.deepEqual(
    await page.evaluate(() => window.__queueCalls),
    [["paused", "paused-job", false]],
    "resume must not become immediate guidance",
  );
  for (const width of [375, 700, 1100]) {
    await page.setViewportSize({ width, height: 950 });
    assert(
      await page.locator(".queue-pause-notice").evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      "pause notice overflows",
    );
    assert(
      await page.locator(".queue-resume").evaluate((e) => {
        const a = e.getBoundingClientRect(),
          b = e.closest(".task-tray").getBoundingClientRect();
        return a.left >= b.left && a.right <= b.right + 1;
      }),
      "resume control out of frame",
    );
    await page.screenshot({
      path: resolve(output, "paused-queue-" + width + ".png"),
      fullPage: true,
    });
  }
  const editor = page.locator('[contenteditable="true"]');
  await editor.fill("@team");
  await page.getByRole("option", { name: /team.*启动团队协作/ }).waitFor();
  await page.screenshot({ path: resolve(output, "team-mention.png"), fullPage: true });
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "split planning control stays hidden",
          "normal user-facing result remains",
          "six planning turns never claim six work tasks completed",
          "empty active reply displays connection status",
          "queue acceptance displays before preparation",
          "team mention appears in actual editor menu",
          "paused queue wraps within 375/700/1100 frames; resume uses explicit continuation",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log("PASS team output, queue and @team editor UI");
} finally {
  await browser.close();
  server.close();
}
