import { createServer } from "vite";
import { chromium, webkit } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

// Production App and Markdown worker; only remote transport and persisted state are fixtures.
const output = resolve(
  process.env.LUMO_SESSION_QA_OUTPUT ||
    ".lumo/sessions/af9b3c4a-e0a6-4e43-af86-de71e03e2c4e/artifacts/e17a8a31-28ce-453e-8e0b-8c7466f985bb",
);
const loadingDelay = Number(process.env.LUMO_SESSION_QA_LOADING_MS || 500);
await mkdir(output, { recursive: true });
const source = `
import React from 'react';import {createRoot} from 'react-dom/client';
import {App} from './App';import {useHub} from './lib/store';
import {devices} from './lib/devices';
import {useComputerWorkspace,openComputerSession,leaveComputerSession} from './lib/computer-workspace';
import './styles.less';import './theme.less';import './pet.less';import './quick-starts.less';
const markdown = label => '# '+label+'\\n\\n**消息结构验证**\\n\\n| 检查项 | 状态 |\\n| --- | --- |\\n| 设备切换 | 正常 |\\n\\n- 第一项\\n- 第二项\\n\\n'+ '\`\`\`ts\\nconst device = "'+label+'";\\n\`\`\`';
const message=(label,i)=>({id:'message-'+i,role:i%2?'assistant':'user',name:i%2?'Codex':'你',time:Date.now(),status:'completed',text:markdown(label+' '+i),blocks:[{id:'text-'+i,type:'text',text:markdown(label+' '+i)}]});
const messages=label=>Array.from({length:40},(_,i)=>message(label,i));
const session={id:'same-session',name:'本机会话',created:1,workspaceId:'project',agentId:'codex',roleIds:[],contextIds:[],nativeIds:{},mode:'single',status:'idle',messages:messages('本机')};
useHub.setState({ready:true,page:'workbench',activeSession:session.id,activeWorkspace:'project',init:async()=>{},scan:async()=>{},save:async()=>{},sessions:[session],workspaces:[{id:'project',name:'Lumo',path:'/fixture/Lumo'}],detections:[{id:'codex',installed:true}],plugins:[],resources:[],activityFloatEnabled:false});
const listeners=new Set(),connections=new Map(),fullSnapshots=new Map();
const computers=['remote-a','remote-b'].map((id,i)=>({id,computerId:id,name:i?'Windows 工作站':'Mac 工作站',authorized:true,role:'desktop',added:1}));
for(const computer of computers){const snapshot={device:{id:computer.id,name:computer.name},capabilities:['desktop_workspace_v1'],workspaces:[{id:'project',name:computer.name+'项目'}],agents:[{id:'codex',name:'Codex'}],sessions:[{...session,messageView:'full',name:computer.name+'会话',messages:messages(computer.name)}],updated:1};fullSnapshots.set(computer.id,snapshot);connections.set(computer.id,{status:'connected',authorization:'approved',snapshot:{...snapshot,sessions:[{...snapshot.sessions[0],messageView:'preview',messages:[{...message(computer.name,39),text:'PREVIEW_ONLY',blocks:[{id:'preview',type:'text',text:'PREVIEW_ONLY'}]}]}]}})};
devices.subscribe=fn=>{listeners.add(fn);return()=>listeners.delete(fn)};
devices.snapshotFor=id=>connections.get(id);
devices.updateSnapshotFor=(id,snapshot)=>{connections.set(id,{...connections.get(id),snapshot});for(const fn of listeners)fn()};
devices.requestToDevice=async(id,method)=>{await new Promise(r=>setTimeout(r,${loadingDelay}));if(method==='snapshot')return fullSnapshots.get(id);if(method==='composer_catalog')return {mentions:[],agents:[],workspaces:[]};if(method==='session_index')return {items:[],complete:true,updated:1,version:'fixture'};throw Error('Unexpected fixture request '+method)};
useComputerWorkspace.setState({computers,scopes:{sessions:'all',tasks:'local',schedules:'local'},indexes:Object.fromEntries(computers.map(c=>[c.id,{items:[{...session,messages:undefined,name:c.name+'会话'}],version:'fixture',complete:true,loading:false,error:'',updated:1}]))});
window.sessionQA={open:id=>id==='local'?leaveComputerSession():openComputerSession(id,'same-session'),resizeSidebar:width=>useHub.getState().update({sidebarWidth:width}),collapse:value=>useHub.getState().update({sidebarCollapsed:value}),theme:value=>document.documentElement.dataset.theme=value};
createRoot(document.getElementById('root')).render(<App initialOnboarding={false}/>);
`;
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_SESSION_QA_PORT || 1487),
    strictPort: true,
  },
  plugins: [
    {
      name: "device-session-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code.replace(
            "export const desktop = isLumoDesktop();",
            "export const desktop = false;",
          );
        if (id === resolve("apps/desktop/src/App.tsx"))
          return code.replace(
            "const nativeMac = desktop && /Mac/.test(navigator.platform);",
            "const nativeMac = true;",
          );
      },
    },
  ],
});
await vite.listen();
console.log("SESSION_QA_URL " + vite.resolvedUrls.local[0]);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const reports = [];
  try {
    for (const engine of process.argv.includes("--webkit") ? [webkit] : [chromium]) {
      const browser = await engine.launch({
        ...(engine === chromium ? { channel: "chrome" } : {}),
        headless: true,
      });
      const context = await browser.newContext({
        viewport: { width: 1440, height: 940 },
        recordVideo: { dir: output, size: { width: 1440, height: 940 } },
      });
      const page = await context.newPage();
      const errors = [],
        checks = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(15000);
      try {
        await page.goto(vite.resolvedUrls.local[0]);
        await page.waitForLoadState("networkidle");
        const active = page.locator(".workbench > .conversation:visible");
        await active.waitFor();
        await page.evaluate(() => {
          window.previewPaints = [];
          window.previewObserver = new MutationObserver(() => {
            const remote = document.querySelector(".computer-remote-conversation");
            if (remote?.textContent.includes("PREVIEW_ONLY"))
              window.previewPaints.push(remote.textContent);
          });
          window.previewObserver.observe(document.querySelector(".workbench"), {
            subtree: true,
            childList: true,
            characterData: true,
          });
        });
        for (let cycle = 0; cycle < 3; cycle++) {
          for (const id of ["local", "remote-a", "remote-b", "local"]) {
            await page.evaluate((id) => window.sessionQA.open(id), id);
            if (id === "remote-a" && cycle === 0) {
              const loading = page.locator(".computer-remote-loading");
              await loading.waitFor({ state: "visible" });
              const geometry = await loading.evaluate((element) => {
                const content = element.querySelector(".computer-remote-loading-content");
                const area = element.closest(".conversation-scroll");
                const contentBounds = content.getBoundingClientRect();
                const areaBounds = area.getBoundingClientRect();
                const style = getComputedStyle(content);
                return {
                  centeredX: Math.abs(
                    contentBounds.left +
                      contentBounds.width / 2 -
                      (areaBounds.left + areaBounds.width / 2),
                  ),
                  centeredY: Math.abs(
                    contentBounds.top +
                      contentBounds.height / 2 -
                      (areaBounds.top + areaBounds.height / 2),
                  ),
                  background: style.backgroundColor,
                  borderWidth: style.borderWidth,
                  shadow: style.boxShadow,
                };
              });
              assert(geometry.centeredX < 2 && geometry.centeredY < 2);
              assert.equal(geometry.background, "rgba(0, 0, 0, 0)");
              assert.equal(geometry.borderWidth, "0px");
              assert.equal(geometry.shadow, "none");
              await page.screenshot({
                path: join(output, `${engine.name()}-remote-loading.png`),
                animations: "disabled",
                timeout: 30000,
              });
              checks.push("remote conversation shows centered loading without a card surface");
            }
            const marker =
              id === "local" ? "本机" : id === "remote-a" ? "Mac 工作站" : "Windows 工作站";
            await page.waitForFunction((marker) => {
              const conversation = [
                ...document.querySelectorAll(".workbench > .conversation"),
              ].find((el) => el.getBoundingClientRect().height > 0);
              const markdown = [...(conversation?.querySelectorAll(".markdown") || [])];
              return markdown.some(
                (el) =>
                  el.querySelector("h1")?.textContent === marker + " 39" &&
                  el.querySelector("table") &&
                  el.querySelector("pre code"),
              );
            }, marker);
            const state = await active.evaluate((el) => {
              const scroll = el.querySelector(".conversation-scroll");
              const rows = [...el.querySelectorAll("article.message")];
              const overlaps = rows.some(
                (row, i) =>
                  i &&
                  row.getBoundingClientRect().top < rows[i - 1].getBoundingClientRect().bottom - 1,
              );
              return {
                gap: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight,
                overlaps,
                count: [...document.querySelectorAll(".workbench > .conversation")].filter(
                  (el) => el.getBoundingClientRect().height > 0,
                ).length,
              };
            });
            assert(state.gap < 3, `${id}: bottom gap ${state.gap}`);
            assert(!state.overlaps, `${id}: messages overlap`);
            assert.equal(state.count, 1);
            console.log(engine.name(), cycle, id, state);
            if (cycle === 0)
              await page.screenshot({
                path: join(output, `${engine.name()}-${id}.png`),
                animations: "disabled",
                timeout: 30000,
              });
          }
        }
        checks.push(
          "three local → Mac → Windows → local cycles, same session/message IDs, formatted Markdown, no overlaps, stays at bottom",
        );
        assert.equal(await page.evaluate(() => window.previewPaints.length), 0);
        checks.push(
          "a cold remote session never paints the partial preview before its complete message structure arrives",
        );
        const viewport = active.locator(".conversation-scroll");
        await viewport.hover();
        await page.mouse.wheel(0, -550);
        await page.waitForTimeout(250);
        const anchor = await viewport.evaluate((el) => {
          const top = el.getBoundingClientRect().top;
          const row = [...el.querySelectorAll("article.message")].find(
            (row) => row.getBoundingClientRect().bottom > top,
          );
          return { id: row.id, offset: row.getBoundingClientRect().top - top };
        });
        await page.evaluate(() => window.sessionQA.open("remote-a"));
        await page.locator(".computer-remote-conversation").waitFor();
        await page.evaluate(() => window.sessionQA.open("local"));
        const restored = await viewport.evaluate(
          (el, id) =>
            document.getElementById(id).getBoundingClientRect().top -
            el.getBoundingClientRect().top,
          anchor.id,
        );
        assert(Math.abs(restored - anchor.offset) < 2);
        checks.push(
          "returning to the hidden local conversation restores the same message and reading offset",
        );
        for (const width of [1440, 1280, 1150, 1050, 1150, 1440]) {
          await page.setViewportSize({ width, height: width === 1050 ? 700 : 940 });
          for (const collapsed of [false, true]) {
            await page.evaluate((value) => window.sessionQA.collapse(value), collapsed);
            const centers = await page.locator(".desktop-titlebar").evaluate((el) =>
              [...el.querySelectorAll("button")].map((button) => {
                const r = button.getBoundingClientRect();
                return r.y + r.height / 2;
              }),
            );
            assert(
              centers.every((y) => Math.abs(y - 24) < 1),
              `${width}: header button centers ${centers}`,
            );
          }
        }
        checks.push(
          "header buttons remain centered at y=24 through 1050–1440 px resizing with sidebar expanded/collapsed",
        );
        assert.deepEqual(errors, []);
        reports.push({ engine: engine.name(), passed: true, checks, errors });
      } catch (error) {
        await page.screenshot({ path: join(output, `${engine.name()}-failure.png`) });
        reports.push({
          engine: engine.name(),
          passed: false,
          checks,
          errors,
          error: String(error),
        });
        throw error;
      } finally {
        await context.close();
        await page.video()?.saveAs(join(output, `${engine.name()}-device-switch-demo.webm`));
        await browser.close();
      }
    }
  } finally {
    await writeFile(
      join(output, "device-session-verification.json"),
      JSON.stringify(reports, null, 2),
    );
    console.log(JSON.stringify(reports, null, 2));
    await vite.close();
  }
}
