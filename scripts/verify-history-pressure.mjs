import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { historyShape } from "./fixtures/history-shape.mjs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { build } from "vite";
import { chromium, webkit } from "playwright";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { verifyHistoryPressureNative } from "./lib/verify-history-pressure-native.mjs";

const phase = process.env.LUMO_SCROLL_PHASE || "after";
const output = resolve(process.env.LUMO_SCROLL_OUTPUT || "work/qa/history-pressure");
const cpuRate = Number(process.env.LUMO_SCROLL_CPU || 4);
await mkdir(output, { recursive: true });
const temporary = process.env.LUMO_SCROLL_BUILD_DIR
  ? resolve(process.env.LUMO_SCROLL_BUILD_DIR)
  : await mkdtemp(join(tmpdir(), "lumo-history-pressure-"));
await mkdir(temporary, { recursive: true });
let shape;
try {
  shape = JSON.parse(await readFile(join(output, "workload.json"), "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  shape = historyShape();
  await writeFile(join(output, "workload.json"), JSON.stringify(shape, null, 2));
}
const workloadDigest = createHash("sha256").update(JSON.stringify(shape)).digest("hex");
const baseline =
  phase === "before"
    ? execFileSync("git", ["show", "HEAD:apps/desktop/src/components/MessageHistory.tsx"], {
        encoding: "utf8",
      })
    : undefined;
const source = `
import React,{Profiler}from'react';import{createRoot}from'react-dom/client';
import{MessageHistory}from'./components/MessageHistory';import{useConversationScroll}from'./lib/use-conversation-scroll';
import{useHub}from'./lib/store';import{initial}from'./lib/hub-defaults';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const shape=${JSON.stringify(shape)},repeat=6;
const messages=Array.from({length:repeat},(_,copy)=>shape.map((message,index)=>({id:'pressure-'+copy+'-'+index,role:message.role,name:message.role==='user'?'你':'Codex',agentId:'qa',time:1,status:'completed',runId:'run-'+copy+'-'+index,blocks:message.blocks.map((block,k)=>({id:'b-'+copy+'-'+index+'-'+k,type:block.type,status:'completed',title:block.type==='tool'?'commandExecution':undefined,text:block.type==='text'?('记录 '+copy+'-'+index+'-'+k+'\\n\\n'+('当前验证长会话在持续输出、快速滚动与资源压力下的阅读体验。\\n\\n').repeat(Math.max(1,Math.ceil(block.length/35)))):JSON.stringify({type:'commandExecution',command:'synthetic verification',aggregatedOutput:'x'.repeat(block.length),status:'completed'})}))}))).flat();
const session={id:'pressure',name:'长会话滚动压力验收',workspaceId:'',agentId:'qa',mode:'single',roleIds:[],profileId:'',nativeIds:{},created:1,status:'completed',messages};
useHub.setState({...initial,ready:true,page:'workbench',sessions:[session],activeSession:'pressure',petEnabled:false,save:async()=>{}});
window.__qa={hub:useHub,shape,commits:[],parses:0};
function Demo(){const session=useHub(state=>state.sessions[0]);const c=useConversationScroll(session.id);return <main className='conversation' style={{height:'100vh'}}><header style={{padding:'14px 24px',borderBottom:'1px solid var(--border)'}}>长会话滚动压力验收</header><div className='conversation-scroll' ref={c.scroll} tabIndex={0}><div className='conversation-content' ref={c.content}><Profiler id='history' onRender={(_,phase,duration)=>window.__qa.commits.push({phase,duration})}><MessageHistory key={session.id} session={session} onReference={()=>{}}/></Profiler></div></div><footer style={{padding:'16px 24px',borderTop:'1px solid var(--border)'}}><input aria-label='验收输入' placeholder='随心输入，开始一个任务…' style={{width:'100%'}}/></footer></main>}
createRoot(document.getElementById('root')).render(<Demo/>);
`;
let childServer, browser, context;
const errors = [];
try {
  if (!process.env.LUMO_SCROLL_SKIP_BUILD)
    await build({
      root: resolve("apps/desktop"),
      configFile: resolve("apps/desktop/vite.config.ts"),
      logLevel: "error",
      build: { outDir: temporary, emptyOutDir: true },
      plugins: [
        {
          name: "history-pressure-fixture",
          enforce: "pre",
          resolveId(id, importer) {
            if (id === "@tauri-apps/api/event") return "\0pressure-events";
            if (/(?:^|\/)bridge$/.test(id) && importer?.includes("/apps/desktop/src/"))
              return "\0pressure-bridge";
          },
          load(id) {
            if (id === "\0pressure-events")
              return "export async function listen(){return()=>{}};export async function emit(){}";
            if (id === "\0pressure-bridge")
              return `export const desktop=true,uid=()=>crypto.randomUUID(),errorText=e=>e.message||String(e),formatTime=()=>"22:40",chooseFile=async()=>null,chooseDirectory=async()=>null;export async function call(command){if(command==='artifact_inventory')return [];return null;}`;
          },
          transform(code, id) {
            if (id === resolve("apps/desktop/src/main.tsx")) return source;
            if (baseline && id === resolve("apps/desktop/src/components/MessageHistory.tsx"))
              return baseline;
          },
        },
      ],
    });
  childServer = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, "http://localhost").pathname;
      const file = resolve(temporary, "." + (path === "/" ? "/index.html" : path));
      if (!file.startsWith(temporary + "/")) throw Error("path");
      response.setHeader(
        "Content-Type",
        file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".html")
              ? "text/html"
              : "application/octet-stream",
      );
      response.end(await readFile(file));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => childServer.listen(0, "127.0.0.1", done));
  const engine = process.env.LUMO_SCROLL_ENGINE || "chromium";
  const url = "http://127.0.0.1:" + childServer.address().port;
  if (engine === "system-webkit") {
    await verifyHistoryPressureNative(url, { output, temporary, workloadDigest });
  } else {
    browser = await (engine === "webkit" ? webkit : chromium).launch(
      engine === "webkit" ? { headless: true } : { channel: "chrome", headless: true },
    );
    context = await browser.newContext({
      viewport: { width: 1200, height: 900 },
      recordVideo: { dir: temporary, size: { width: 1200, height: 900 } },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.__longTasks = [];
      try {
        new PerformanceObserver((list) =>
          window.__longTasks.push(
            ...list.getEntries().map((e) => ({ start: e.startTime, duration: e.duration })),
          ),
        ).observe({ type: "longtask", buffered: true });
      } catch {}
    });
    const client = engine === "chromium" ? await context.newCDPSession(page) : undefined;
    await client?.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
    await page.goto(url);
    await page.getByRole("textbox", { name: "验收输入" }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll(".messages>.message").length > 0);
    const viewport = page.locator(".conversation-scroll");
    await viewport.hover();
    await page.evaluate(() => {
      window.__frames = [];
      window.__watch = true;
      let previous = performance.now();
      const record = () => {
        if (!window.__watch) return;
        const v = document.querySelector(".conversation-scroll"),
          r = v.getBoundingClientRect(),
          rows = [...v.querySelectorAll(".messages>.message")],
          now = performance.now();
        window.__frames.push({
          time: now,
          gap: now - previous,
          y: v.scrollTop,
          mounted: rows.length,
          visible: rows.filter((el) => {
            const b = el.getBoundingClientRect();
            return b.bottom > r.top + 5 && b.top < r.bottom - 5;
          }).length,
        });
        previous = now;
        requestAnimationFrame(record);
      };
      requestAnimationFrame(record);
    });
    await client?.send("Profiler.enable");
    await client?.send("Profiler.start");
    const wheelMs = [];
    for (let i = 0; i < 16; i++) {
      const started = performance.now();
      await page.mouse.wheel(0, i < 12 ? -900 : 900);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      wheelMs.push(performance.now() - started);
      if (i === 6)
        await page.screenshot({ path: join(output, phase + "-" + engine + "-scroll.png") });
    }
    await page.evaluate(() => {
      const v = document.querySelector(".conversation-scroll");
      v.scrollTop = v.scrollHeight;
    });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await page
      .locator(".messages>.message")
      .last()
      .getByRole("button", { name: "复制回复", exact: true })
      .focus();
    const retainedFocus = await page.evaluate(async () => {
      const active = document.activeElement;
      const v = document.querySelector(".conversation-scroll");
      v.scrollTop = (v.scrollHeight - v.clientHeight) * 0.55;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        mounted: v.querySelectorAll(".messages>.message").length,
        focusPreserved: document.activeElement === active,
      };
    });
    await page.screenshot({ path: join(output, phase + "-" + engine + "-focused-scroll.png") });
    const { profile } = client ? await client.send("Profiler.stop") : { profile: undefined };
    if (profile)
      await writeFile(join(output, phase + "-" + engine + ".cpuprofile"), JSON.stringify(profile));
    const result = await page.evaluate(() => {
      window.__watch = false;
      const frames = window.__frames,
        sort = frames.map((f) => f.gap).sort((a, b) => a - b);
      return {
        frames: frames.length,
        blankFrames: frames.filter((f) => !f.visible).length,
        maxMounted: Math.max(...frames.map((f) => f.mounted)),
        frameP95: sort[Math.floor(sort.length * 0.95)],
        maxFrameGap: Math.max(...sort),
        longTasks: window.__longTasks,
        commits: window.__qa.commits,
      };
    });
    const appendedAtBottom = await viewport.evaluate(async (el) => {
      const paint = () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      document.querySelector('[aria-label="验收输入"]').focus();
      el.scrollTop = el.scrollHeight - el.clientHeight * 2;
      await paint();
      el.scrollTop = el.scrollHeight;
      await paint();
      const hub = window.__qa.hub;
      const session = hub.getState().sessions[0];
      const id = "pressure-appended";
      return new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          clearTimeout(timeout);
          observer.disconnect();
          resolve(!!el.querySelector(`[data-message-id="${id}"]`));
        });
        const timeout = setTimeout(() => {
          observer.disconnect();
          resolve(false);
        }, 2000);
        observer.observe(el, { childList: true, subtree: true, attributes: true });
        hub.setState({
          sessions: [
            {
              ...session,
              messages: [
                ...session.messages,
                {
                  ...session.messages[0],
                  id,
                  blocks: [{ id, type: "text", text: "回到底部后追加的消息。" }],
                },
              ],
            },
          ],
        });
      });
    });
    const report = {
      phase,
      engine,
      cpuRate: engine === "chromium" ? cpuRate : 1,
      workloadMessages: shape.length * 6,
      workloadDigest,
      ...result,
      retainedFocus,
      appendedAtBottom,
      wheelMs,
      maxLongTask: Math.max(0, ...result.longTasks.map((t) => t.duration)),
      errors,
    };
    await writeFile(join(output, phase + "-" + engine + ".json"), JSON.stringify(report, null, 2));
    console.log(
      JSON.stringify({
        ...report,
        commits: report.commits.length,
        longTasks: report.longTasks.length,
      }),
    );
    await context.close();
    await page.video()?.saveAs(join(output, phase + "-" + engine + ".webm"));
    if (phase !== "before") {
      assert.equal(report.blankFrames, 0, "scroll exposed a virtual spacer");
      assert(report.maxMounted < 60, "mounted history must remain bounded");
      assert(
        report.retainedFocus.mounted < 60,
        "offscreen focus must not mount the entire intervening history",
      );
      assert(
        report.retainedFocus.focusPreserved,
        "reading older history must preserve keyboard focus",
      );
      assert(
        report.appendedAtBottom,
        "returning to the end must render the next append immediately",
      );
      assert.deepEqual(errors, []);
    }
  }
} finally {
  await context?.close();
  await browser?.close();
  childServer?.close();
  if (!process.env.LUMO_SCROLL_BUILD_DIR) await rm(temporary, { recursive: true, force: true });
}
