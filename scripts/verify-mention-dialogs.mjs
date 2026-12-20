import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "vite";
import { chromium, webkit } from "playwright";

const output = resolve(process.env.LUMO_MENTION_QA_OUTPUT || "work/qa/mention-dialogs");
const baseline = process.argv.includes("--baseline");
await mkdir(output, { recursive: true });
const source = `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{SchedulesPage}from'./components/Schedules';import{Modal}from'./components/Modal';
import{Modal as NativeModal}from'@lumo/ui/dialog';import{RichEditor}from'./components/RichEditor';
import{TaskInboxComposer}from'./components/TaskInboxComposer';import{useHub}from'./lib/store';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';import'../../../packages/ui/plugin.less';
const resources=Array.from({length:24},(_,i)=>({id:'resource-'+i,name:'项目规范 '+String(i+1).padStart(2,'0'),kind:'knowledge',path:'/fixture/rules/'+i+'.md',content:'验收资料',enabled:true}));
const task={id:'schedule',name:'项目巡检',prompt:'检查项目状态',workspaceId:'project',agentId:'codex',profileId:'',permissionMode:'ask',frequency:'daily',time:'09:00',intervalMinutes:30,enabled:false,nextRun:Date.now()+86400000,runs:[],createdAt:Date.now()};
useHub.setState({ready:true,page:'schedules',sessions:[],workspaces:[{id:'project',name:'Lumo',path:'/fixture'}],agents:[{id:'codex',name:'Codex',protocol:'codex',command:'codex',args:[],env:{}}],detections:[{id:'codex',installed:true}],resources,profiles:[],roles:[],plugins:[],schedules:[task],libraryRoot:'/fixture',scan:async()=>{},save:async()=>{}});
const members=resources.map(r=>({id:'resource:'+r.id,name:r.name,kind:r.kind}));
function App(){const[mode,setMode]=useState(''),[nested,setNested]=useState(false),[text,setText]=useState(''),[draft,setDraft]=useState({title:'验收任务',instruction:'检查引用',note:'',workspaceId:'project',agentId:'codex',profileId:'',permissionMode:'ask',parameters:{}});
const editor=<RichEditor label="引用验收输入" value={text} onChange={setText} onSubmit={()=>{}} submitOnEnter={false} placeholder="输入 @ 引用项目资料" resources={members} commands={[{id:'inspect',name:'inspect',description:'检查项目'}]}/>;
return <div className="app-shell"><nav style={{display:'flex',gap:12,padding:12}}>{['任务编辑','原生弹窗','嵌套弹窗'].map(m=><button key={m} onClick={()=>{setText('');setMode(m)}}>{m}</button>)}</nav><SchedulesPage/>
{mode==='任务编辑'&&<Modal title="编辑任务引用" onClose={()=>setMode('')}><TaskInboxComposer draft={draft} disabled={false} onImportingChange={()=>{}} onChange={(k,v)=>setDraft(d=>({...d,[k]:v}))}/></Modal>}
{mode==='原生弹窗'&&<NativeModal title="原生弹窗引用" onClose={()=>setMode('')}>{editor}</NativeModal>}
{mode==='嵌套弹窗'&&<Modal title="外层弹窗" onClose={()=>setMode('')}><button onClick={()=>setNested(true)}>打开内层编辑</button>{nested&&<Modal title="内层弹窗" onClose={()=>setNested(false)}>{editor}<div style={{height:900}}>滚动区域</div></Modal>}</Modal>}
</div>};createRoot(document.getElementById('root')).render(<App/>);
`;
const vite = await createServer({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  server: {
    host: "127.0.0.1",
    port: Number(process.env.LUMO_MENTION_QA_PORT || 1491),
    strictPort: true,
  },
  plugins: [
    {
      name: "mention-dialog-fixture",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code
            .replace("export const desktop = isLumoDesktop();", "export const desktop = false;")
            .replace(
              "  if (desktop) {",
              '  if (command === "notification_channels" || command === "agent_commands") return [] as T;\n  if (desktop) {',
            );
        if (baseline && id === resolve("packages/ui/style.less"))
          return code.replace(
            '@import "./rich-editor.less";',
            execFileSync("git", ["show", "HEAD:packages/ui/rich-editor.less"], {
              encoding: "utf8",
            }),
          );
        if (
          baseline &&
          ["packages/ui/rich-editor.tsx", "packages/ui/rich-editor.less"].some(
            (p) => id === resolve(p),
          )
        )
          return execFileSync("git", ["show", "HEAD:" + id.slice(process.cwd().length + 1)], {
            encoding: "utf8",
          });
      },
    },
  ],
});
await vite.listen();
console.log("MENTION_QA_URL " + vite.resolvedUrls.local[0]);
if (process.argv.includes("--serve")) await new Promise(() => {});
else {
  const results = [];
  try {
    for (const [engine, launcher] of [
      ["chromium", chromium],
      ["webkit", webkit],
    ]) {
      if (engine === "webkit" && process.env.LUMO_QA_CHROMIUM_ONLY === "1") continue;
      const browser = await launcher.launch({
        headless: true,
        ...(engine === "chromium" ? { channel: "chrome" } : {}),
      });
      const context = await browser.newContext({
        viewport: { width: 1280, height: 850 },
        recordVideo: { dir: output, size: { width: 1280, height: 850 } },
      });
      const page = await context.newPage(),
        errors = [];
      page.setDefaultTimeout(12_000);
      page.on("pageerror", (e) => errors.push(e.message));
      const popup = page.getByRole("listbox", { name: "引用与命令建议" });
      const hit = () =>
        popup.evaluate((el) => {
          const r = el.getBoundingClientRect(),
            node = document.elementFromPoint(r.left + 24, r.top + 54);
          return {
            visible: !!node && el.contains(node),
            viewport:
              r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1,
            scrollable: el.scrollHeight > el.clientHeight,
          };
        });
      const mention = async (editor) => {
        await editor.fill("");
        await editor.pressSequentially("@");
        await popup.waitFor();
      };
      const checkPopup = async (label) => {
        const state = await hit();
        assert(state.visible && state.viewport, label + ": " + JSON.stringify(state));
        results.push({ engine, check: label, ...state });
      };
      try {
        await page.goto(vite.resolvedUrls.local[0]);
        await page.getByRole("button", { name: "编辑 项目巡检", exact: true }).click();
        const schedule = page.getByRole("dialog", { name: "编辑定时任务", exact: true });
        const editor = schedule.getByRole("textbox", { name: "定时任务指令" });
        await mention(editor);
        if (baseline) {
          assert.equal((await hit()).visible, false, "baseline must reproduce the covered popup");
          await page.screenshot({ path: join(output, engine + "-before.png") });
          results.push({ engine, check: "baseline reproduces obscured schedule popup" });
          continue;
        }
        await checkPopup("schedule dialog hit testing");
        await page.screenshot({ path: join(output, engine + "-schedule-references.png") });
        await popup.getByRole("option", { name: "加载更多知识库" }).click();
        await popup.getByRole("option", { name: "项目规范 06", exact: false }).click();
        assert((await editor.textContent()).includes("项目规范 06"));
        await mention(editor);
        while (await popup.getByRole("option", { name: "加载更多知识库" }).count())
          await popup.getByRole("option", { name: "加载更多知识库" }).click();
        assert((await hit()).scrollable, "expanded references must scroll inside the popup");
        await popup.getByRole("option", { name: "项目规范 24", exact: false }).click();
        assert((await editor.textContent()).includes("项目规范 24"));
        await mention(editor);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        assert((await editor.textContent()).includes("项目规范 02"));
        await mention(editor);
        await page.keyboard.press("Escape");
        await popup.waitFor({ state: "hidden" });
        assert(await schedule.isVisible());
        await editor.fill("");
        await editor.pressSequentially("/");
        await popup.waitFor();
        await checkPopup("slash commands share the corrected layer");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await schedule.waitFor({ state: "hidden" });
        for (const [mode, title, label] of [
          ["任务编辑", "编辑任务引用", "补充说明"],
          ["原生弹窗", "原生弹窗引用", "引用验收输入"],
          ["嵌套弹窗", "内层弹窗", "引用验收输入"],
        ]) {
          await page.getByRole("button", { name: mode, exact: true }).click();
          if (mode === "嵌套弹窗") await page.getByRole("button", { name: "打开内层编辑" }).click();
          const dialog = page.getByRole("dialog", { name: title, exact: true });
          const field = dialog.getByRole("textbox", { name: label, exact: true });
          await mention(field);
          await checkPopup(mode);
          await popup.getByRole("option", { name: "项目规范 01", exact: false }).click();
          assert((await field.textContent()).includes("项目规范 01"));
          if (mode === "嵌套弹窗") {
            await mention(field);
            await dialog.locator(".modal-body").evaluate((el) => (el.scrollTop = 65));
            await checkPopup("nested modal scroll repositions suggestions");
            await page.keyboard.press("Escape");
          }
          for (const width of [420, 1280]) {
            await page.setViewportSize({ width, height: 620 });
            await field.scrollIntoViewIfNeeded();
            await mention(field);
            await checkPopup(mode + " viewport " + width);
            await page.keyboard.press("Escape");
          }
          await page.screenshot({ path: join(output, engine + "-" + mode + ".png") });
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          if (mode === "嵌套弹窗") await page.keyboard.press("Escape");
        }
        assert.deepEqual(errors, []);
      } catch (error) {
        await page.screenshot({ path: join(output, engine + "-failure.png") });
        throw error;
      } finally {
        await context.close();
        await page.video()?.saveAs(join(output, engine + "-references.webm"));
        await browser.close();
      }
    }
  } finally {
    await vite.close();
    await writeFile(join(output, "checks.json"), JSON.stringify({ baseline, results }, null, 2));
  }
}
