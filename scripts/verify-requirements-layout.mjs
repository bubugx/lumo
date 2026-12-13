import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, copyFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const output = resolve("work/requirements-layout-2026-11-15");
await mkdir(output, { recursive: true });
const html = await readFile("plugins/requirements/panel.html", "utf8");
const script = await readFile("plugins/requirements/index.js", "utf8");
const now = Date.now(),
  hour = 3600000;
const fixture = {
  id: "layout",
  number: "REQ-0001",
  title: "需求甘特图与编辑布局验收",
  status: "ready",
  priority: "normal",
  revision: 1,
  documentRevision: 1,
  createdAt: now - 36 * hour,
  updatedAt: now,
  tags: [],
  assigneeIds: [],
  associations: { sessionIds: ["qa"], projectIds: [] },
  workflow: { states: [{ id: "ready", label: "待开发", terminal: false }], transitions: [] },
  plainText: "完整的需求文档",
  document: {
    type: "doc",
    content: Array.from({ length: 45 }, (_, i) => ({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: `${i + 1}. 验收内容：编辑工具栏应始终贴住顶部信息栏，长文档滚动不改变其位置。`,
        },
      ],
    })),
  },
  activity: [],
  comments: [],
};
for (const [i, kind] of ["delivery", "review", "development", "testing"].entries()) {
  const at = now - (i === 3 ? 1 : 30 - i * 5) * hour;
  fixture.comments.push({
    id: "comment-" + i,
    kind,
    at,
    body: "已完成本阶段工作",
    actor: { role: ["product-strategist", "architect", "builder", "qa"][i] },
  });
  fixture.activity.push({
    id: "activity-" + i,
    kind: "comment",
    at,
    actor: { name: "QA", role: "测试" },
    details: { commentId: "comment-" + i },
  });
}
// A short but nonzero stage must also keep its label readable.
fixture.activity.push({
  id: "short-stage",
  kind: "status",
  at: now - 35.99 * hour,
  actor: { name: "QA", role: "测试" },
  details: { to: "ready" },
});
const markup = `<html><head><style>:root{--surface:#fff;--soft:#f7f7f8;--text:#30343b;--line:#e4e5e7;--border:#e4e5e7;--green:#55765f;--muted:#74777c;--muted-strong:#696d73;--accent:#55765f;--green-soft:#edf4ef}body{height:100vh}</style></head><body>${html}<script>${script}</script></body></html>`;
let complete;
const nativeDone = new Promise((r) => (complete = r));
let nativeMarkup;
const nativeAssets = new Map();
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/result") {
    let body = "";
    for await (const c of req) body += c;
    complete(JSON.parse(body));
    res.end("ok");
    return;
  }
  if (nativeAssets.has(req.url)) {
    res.setHeader("Content-Type", "application/javascript");
    res.end(nativeAssets.get(req.url));
    return;
  }
  res.setHeader("Content-Type", "text/html;charset=utf-8");
  res.end(nativeMarkup || markup);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const results = [];
if (process.argv.includes("--native")) {
  const destination = resolve(output, "native");
  await mkdir(destination, { recursive: true });
  await rm(resolve(destination, "native-lumo"), { force: true });
  const bridge = `window.lumo={on:()=>()=>{},invoke:async name=>{const doc=${JSON.stringify(fixture)};if(name==='context.read')return {sessionId:'qa',surface:'tool',roles:[]};if(name==='requirements.bound')return {requirement:doc,requirements:[doc]};if(name==='requirements.get')return doc;if(name==='requirements.list')return {items:[doc],total:1,states:doc.workflow.states};if(name==='requirements.targets')return {sessions:[],projects:[]};if(name==='requirements.groups')return {groups:[]};if(name==='editor.context')return {roles:[],profiles:[]};return null;}};`;
  const qa = `(async()=>{try{const wait=async(fn)=>{for(let i=0;i<150;i++){if(fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Native layout timeout');};const click=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text)?.click();await wait(()=>document.querySelector('h1'));click('甘特图');await wait(()=>document.querySelector('[aria-label="展开甘特图"]'));document.querySelector('[aria-label="展开甘特图"]').click();await wait(()=>document.querySelector('.gantt-expanded .milestone'));for(const bar of document.querySelectorAll('.gantt-expanded .gantt-bar')){const label=bar.querySelector('span'),r=label.getBoundingClientRect(),t=bar.parentElement.getBoundingClientRect();if(r.width<15||label.scrollWidth>label.clientWidth+1||r.left<t.left-1||r.right>t.right+1)throw Error('Native label clipped: '+label.textContent);}document.querySelector('.gantt-expanded .milestone').click();await wait(()=>!document.querySelector('.gantt-expanded'));click('编辑');await wait(()=>document.querySelector('.requirement-editor-toolbar .lde-toolbar'));for(const y of [0,400,1400]){document.querySelector('.document-scroll').scrollTop=y;await new Promise(requestAnimationFrame);const gap=document.querySelector('.lde-toolbar').getBoundingClientRect().top-document.querySelector('.detail-nav').getBoundingClientRect().bottom;if(Math.abs(gap)>1)throw Error('Native toolbar gap: '+gap);}await fetch('http://127.0.0.1:${server.address().port}/result',{method:'POST',body:JSON.stringify({passed:true,checks:['actual native WKWebView labels and milestone activity navigation','toolbar flush at 0/400/1400 scroll']})});}catch(e){await fetch('http://127.0.0.1:${server.address().port}/result',{method:'POST',body:JSON.stringify({passed:false,error:String(e.stack||e)})});}})();`;
  const bridgeSource =
    bridge +
    `;window.addEventListener('error',e=>fetch('http://127.0.0.1:${server.address().port}/result',{method:'POST',body:JSON.stringify({passed:false,error:e.message,stack:e.error?.stack,filename:e.filename,line:e.lineno,column:e.colno})}));`;
  nativeMarkup =
    markup.slice(0, markup.indexOf("<body>")) +
    "<body>" +
    html +
    '<script src="bridge.js"></script><script src="plugin.js"></script><script src="qa.js"></script></body></html>';
  nativeAssets.set("/bridge.js", bridgeSource);
  nativeAssets.set("/plugin.js", script);
  nativeAssets.set("/qa.js", qa);
  await writeFile(resolve(destination, "bridge.js"), bridgeSource);
  await writeFile(resolve(destination, "plugin.js"), script);
  await writeFile(resolve(destination, "qa.js"), qa);
  await writeFile(resolve(destination, "index.html"), nativeMarkup);
  const identifier = "studio.lumo.qa.requirements-layout-" + Date.now(),
    config = resolve(destination, "tauri.qa.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      build: { beforeBuildCommand: "", frontendDist: destination },
      bundle: { active: false, createUpdaterArtifacts: false },
      app: {
        windows: [
          {
            label: "main",
            title: "Requirements layout QA",
            url: "http://127.0.0.1:" + server.address().port,
            width: 1200,
            height: 850,
          },
        ],
      },
    }),
  );
  let native;
  try {
    await new Promise((r, j) => {
      const p = spawn(
        process.execPath,
        [
          resolve("node_modules/@tauri-apps/cli/tauri.js"),
          "build",
          "--debug",
          "--no-bundle",
          "--config",
          config,
        ],
        { cwd: resolve("apps/desktop"), stdio: "inherit" },
      );
      p.on("error", j);
      p.on("exit", (c) => (c === 0 ? r() : j(Error("build " + c))));
    });
    await copyFile(
      resolve("apps/desktop/src-tauri/target/debug/lumo"),
      resolve(output, "native-lumo"),
    );
    native = spawn(resolve(output, "native-lumo"), [], { stdio: "inherit" });
    let timer;
    const result = await Promise.race([
      nativeDone,
      new Promise((_, j) => (timer = setTimeout(() => j(Error("Native layout timeout")), 45000))),
    ]).finally(() => clearTimeout(timer));
    await writeFile(
      resolve(output, "native-result.json"),
      JSON.stringify({ ...result, identifier }, null, 2),
    );
    assert.equal(result.passed, true, JSON.stringify(result));
    console.log("PASS native WKWebView requirements layout");
  } finally {
    native?.kill();
    server.close();
  }
} else {
  try {
    for (const [engine, type] of [["chromium", chromium]]) {
      const browser = await type.launch({
        headless: engine === "chromium",
        timeout: 15000,
        ...(engine === "chromium" ? { channel: "chrome" } : {}),
      });
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.addInitScript((doc) => {
          window.__layoutDoc = doc;
          window.lumo = {
            on: () => () => {},
            invoke: async (name, args) => {
              if (name === "context.read") return { sessionId: "qa", surface: "tool", roles: [] };
              if (name === "requirements.bound") return { requirement: doc, requirements: [doc] };
              if (name === "requirements.get") return doc;
              if (name === "requirements.list")
                return { items: [doc], total: 1, states: doc.workflow.states };
              if (name === "requirements.targets") return { sessions: [], projects: [] };
              if (name === "requirements.groups") return { groups: [] };
              if (name === "editor.context") return { roles: [], profiles: [] };
              if (name === "storage.get") return null;
              return null;
            },
          };
        }, fixture);
        await page.goto("http://127.0.0.1:" + server.address().port);
        await page.getByRole("heading", { name: fixture.title, exact: true }).waitFor();
        for (const [width, stacked] of [
          [1440, false],
          [800, true],
          [420, true],
        ]) {
          await page.setViewportSize({ width, height: 900 });
          const side = await page.locator(".discussion-panel").boundingBox();
          const doc = await page.locator(".document-scroll").boundingBox();
          assert(stacked ? side.y >= doc.y + doc.height - 1 : side.x >= doc.x + doc.width - 1);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("tab", { name: "甘特图", exact: true }).click();
        await page.getByRole("button", { name: "展开甘特图" }).click();
        const dialog = page.getByRole("dialog", { name: "需求执行甘特图" });
        for (const width of [1440, 800, 420]) {
          await page.setViewportSize({ width, height: 900 });
          const labels = await dialog.locator(".gantt-bar").evaluateAll((bars) =>
            bars.map((bar) => {
              const label = bar.querySelector("span"),
                r = label.getBoundingClientRect(),
                track = bar.parentElement.getBoundingClientRect();
              return {
                text: label.textContent,
                width: r.width,
                scroll: label.scrollWidth,
                client: label.clientWidth,
                left: r.left,
                right: r.right,
                trackLeft: track.left,
                trackRight: track.right,
              };
            }),
          );
          for (const label of labels) {
            assert.ok(label.width > 15 && label.scroll <= label.client + 1, JSON.stringify(label));
            assert.ok(
              label.left >= label.trackLeft - 1 && label.right <= label.trackRight + 1,
              JSON.stringify(label),
            );
          }
          assert.equal(await dialog.locator(".milestone").count(), 4);
          await page.screenshot({ path: resolve(output, `${engine}-gantt-${width}.png`) });
          results.push({ engine, width, labels });
        }
        await dialog.locator(".milestone").last().click();
        await dialog.waitFor({ state: "hidden" });
        await page.waitForTimeout(100);
        assert.deepEqual(errors, []);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("button", { name: "编辑", exact: true }).click();
        await page.locator(".requirement-editor-toolbar .lde-toolbar").waitFor();
        for (const scroll of [0, 400, 1400]) {
          await page.locator(".document-scroll").evaluate((el, y) => (el.scrollTop = y), scroll);
          const gap = await page
            .locator(".detail")
            .evaluate(
              (el) =>
                el.querySelector(".lde-toolbar").getBoundingClientRect().top -
                el.querySelector(".detail-nav").getBoundingClientRect().bottom,
            );
          assert.ok(Math.abs(gap) < 1, `toolbar gap at scroll ${scroll}: ${gap}`);
        }
        await page.locator(".lde-canvas .tiptap").click();
        await page.getByRole("button", { name: "加粗", exact: true }).click();
        assert.equal(
          await page
            .getByRole("button", { name: "加粗", exact: true })
            .getAttribute("aria-pressed"),
          "true",
        );
        await page.screenshot({ path: resolve(output, `${engine}-toolbar.png`) });
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    }
    await writeFile(
      resolve(output, "result.json"),
      JSON.stringify(
        {
          passed: true,
          checks: [
            "milestones and short interval labels readable at 1440/800/420px",
            "right edge labels stay inside timeline",
            "activity click exits expanded Gantt",
            "toolbar flush with header at 0/400/1400 scroll",
            "ported toolbar formatting still edits real Tiptap document",
          ],
          results,
        },
        null,
        2,
      ),
    );
    console.log("PASS requirements layout in Chromium");
  } finally {
    server.close();
  }
}
