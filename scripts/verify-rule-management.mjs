import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { build } from "vite";
import { chromium, webkit } from "playwright";

const arg = (key, fallback) => {
  const index = process.argv.indexOf(key);
  return index < 0 ? fallback : process.argv[index + 1];
};
const root = resolve(import.meta.dirname, "..");
const output = resolve(arg("--output", "work/qa/rule-management"));
const tempRoot = arg("--temp-root", tmpdir());
await mkdir(output, { recursive: true });
await mkdir(tempRoot, { recursive: true });
const temporary = await mkdtemp(join(tempRoot, "rule-management-"));
const site = resolve(arg("--site", join(temporary, "site")));
const checks = [],
  errors = [];
const source = `
import React from 'react';import{createRoot}from'react-dom/client';
import{SettingsPage}from'./components/Management';import{useHub}from'./lib/store';
import'./styles.less';import'./theme.less';import'../../../packages/ui/style.less';
const projects=[{id:'a',name:'Lumo',path:'/projects/Lumo'},{id:'b',name:'Lumo',path:'/projects/Lumo-mobile'},{id:'nested',name:'浏览器插件',path:'/projects/Lumo/packages/browser'}];
const library='/fixture/global';
const file=(root,relative,name,body)=>({root,resource:{id:root+'/'+relative,path:root+'/'+relative,name,content:body||'# '+name,kind:'rule',enabled:true}});
window.__files=[file(library,'rules/沟通规范.md','工作沟通规范'),file(library,'rules/交付要求.md','交付与验收要求'),file(projects[0].path,'AGENTS.md','AGENTS'),file(projects[0].path,'.lumo/rules/前端规范.md','前端规范'),file(projects[1].path,'AGENTS.md','AGENTS'),file(projects[1].path,'CLAUDE.md','CLAUDE'),file(projects[2].path,'AGENTS.md','AGENTS'),file('/old/project','AGENTS.md','旧项目规则')];
window.__pickedPaths=['/imports/团队规范.md'];
useHub.setState({libraryRoot:library,activeWorkspace:'a',workspaces:projects,resources:window.__files.filter(f=>f.root!==projects[1].path&&f.root!==projects[2].path).map(f=>f.resource),settingsTarget:{tab:'rule'}});
window.__qa={hub:useHub,open(id){useHub.getState().update({settingsTarget:{tab:'rule',itemId:id}})},theme(value){document.documentElement.dataset.theme=value;document.documentElement.classList.toggle('dark',value==='dark')}};
createRoot(document.getElementById('root')).render(<div style={{display:'flex',height:'100vh'}}><SettingsPage/></div>);
`;
const bridge = `
export const desktop=false;export const uid=()=>crypto.randomUUID();export const errorText=e=>String(e);export const formatTime=t=>new Date(t).toLocaleTimeString('zh-CN');export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;
window.__calls=[];
export async function call(command,args={}){
 window.__calls.push({command,args});
 if(window.__failNext===command){window.__failNext='';throw Error('测试写入失败，请重试');}
 if(command==='library_directory')return '/fixture/global';
 if(command==='scan_resources')return window.__files.filter(f=>f.root===args.cwd).map(f=>({...f.resource}));
 if(command==='create_resource'){
  const root=args.cwd||'/fixture/global',path=root+(args.cwd?'/.lumo':'')+'/rules/'+args.name+'.md';
  if(window.__files.some(f=>f.resource.path===path))throw Error('同名规则已存在');
  window.__files.push({root,resource:{id:path,path,name:args.name,content:args.content,kind:'rule',enabled:true}});return;
 }
 if(command==='write_workspace_file'){const f=window.__files.find(f=>f.resource.path===args.path);if(!f)throw Error('missing file');f.resource={...f.resource,content:args.content};return;}
 if(command==='import_resource'){
  const root=args.cwd||'/fixture/global',name=args.path.split('/').pop().replace(/\\.md$/,''),path=root+(args.cwd?'/.lumo':'')+'/rules/'+name+'.md';
  const resource={id:path,path,name,content:'# 导入的规则',kind:'rule',enabled:false};window.__files.push({root,resource});return resource;
 }
 if(command==='remove_resource'){window.__files=window.__files.filter(f=>f.resource.path!==args.path);return args.cwd+'/trash/resources/test';}
 if(command==='session_deliveries')return{resources:[],errors:[]};
 return [];
}
`;
if (!process.argv.includes("--site"))
  await build({
    root: join(root, "apps/desktop"),
    configFile: join(root, "apps/desktop/vite.config.ts"),
    logLevel: "error",
    build: { outDir: site, emptyOutDir: true, reportCompressedSize: false },
    plugins: [
      {
        name: "rule-management-fixture",
        enforce: "pre",
        resolveId(id, importer) {
          if (/(?:^|\/)bridge$/.test(id) && importer?.includes("/apps/desktop/src/"))
            return "\0rule-bridge";
          if (id === "@tauri-apps/api/event") return "\0rule-events";
          if (id === "@tauri-apps/plugin-dialog") return "\0rule-picker";
        },
        load(id) {
          if (id === "\0rule-events")
            return "export const listen=async()=>()=>{};export const emit=async()=>{};export const emitTo=async()=>{};";
          if (id === "\0rule-bridge") return bridge;
          if (id === "\0rule-picker")
            return "export async function open(){if(window.__holdPicker)return new Promise(resolve=>window.__pickResolve=resolve);return window.__pickedPaths;}export const save=async()=>null;";
        },
        transform(_code, id) {
          if (id === join(root, "apps/desktop/src/main.tsx")) return source;
        },
      },
    ],
  });
const server = createServer(async (req, res) => {
  try {
    const path = join(site, decodeURIComponent(new URL(req.url, "http://localhost").pathname));
    const file = path === site + "/" ? join(site, "index.html") : path;
    assert(file.startsWith(site + "/"));
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/`;
console.log(JSON.stringify({ url, site, output }));
if (process.argv.includes("--preview-only")) await new Promise(() => {});
const engine = arg("--engine", "chromium");
const browser = await (engine === "webkit" ? webkit : chromium).launch(
  engine === "webkit" ? { headless: true } : { channel: "chrome", headless: true },
);
let passed = false,
  context;
try {
  context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    recordVideo: { dir: temporary, size: { width: 1280, height: 800 } },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", (error) => errors.push(String(error)));
  const check = (name) => {
    checks.push({ name, passed: true });
    console.log("PASS " + name);
  };
  const main = page.locator(".settings-page-body");
  const rows = main.locator(".resource-item");
  const selected = async (name) =>
    assert.equal(
      await page
        .locator('.rule-scope-tabs [role="tab"]')
        .filter({ hasText: name })
        .getAttribute("aria-selected"),
      "true",
    );
  const settle = () =>
    page.waitForFunction(
      () => document.querySelector('[role="tabpanel"]')?.getAttribute("aria-busy") === "false",
    );
  const pick = async (path) => {
    await page.getByRole("combobox", { name: "所属项目", exact: true }).click();
    await page
      .getByRole("option")
      .filter({ has: page.getByText(path, { exact: true }) })
      .click();
    await settle();
  };
  const lastCall = (command) =>
    page.evaluate((command) => window.__calls.filter((c) => c.command === command).at(-1), command);
  await page.goto(url);
  await settle();
  await selected("全局规则");
  assert.equal(await rows.count(), 2);
  assert(!(await main.getByText("AGENTS", { exact: true }).count()));
  await page.screenshot({ animations: "disabled", path: join(output, `global-${engine}.png`) });
  check("global tab defaults to global rules only");
  await page.getByRole("tab", { name: "全局规则", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await settle();
  await selected("项目规则");
  assert.equal(await page.locator('[role="tab"]:focus').textContent(), "项目规则");
  assert.equal(await rows.count(), 2);
  assert((await main.locator(".rule-project-scope").textContent()).includes("/projects/Lumo"));
  assert((await rows.first().textContent()).includes("项目规则 · Lumo"));
  await page.screenshot({ animations: "disabled", path: join(output, `project-${engine}.png`) });
  check("keyboard tabs select project rules and show ownership");
  const active = await page.evaluate(() => window.__qa.hub.getState().activeWorkspace);
  await pick("/projects/Lumo-mobile");
  assert.equal(await rows.count(), 2);
  assert.equal(await main.getByText("CLAUDE", { exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeWorkspace), active);
  check(
    "same-name projects are distinguished by paths and selection scans files without switching workspace",
  );
  await main.getByRole("button", { name: "停用 AGENTS", exact: true }).click();
  await main.getByRole("button", { name: "刷新规则", exact: true }).click();
  await main.getByRole("button", { name: "启用 AGENTS", exact: true }).waitFor();
  await pick("/projects/Lumo");
  await main.getByRole("button", { name: "停用 AGENTS", exact: true }).waitFor();
  check("enablement is isolated for same-name rules and survives refresh");
  await pick("/projects/Lumo-mobile");
  await main.getByRole("searchbox", { name: "搜索项目规则" }).fill("前端规范");
  assert.equal(await rows.count(), 0);
  await main.getByRole("button", { name: "清除搜索", exact: true }).last().click();
  await main.getByRole("searchbox", { name: "搜索项目规则" }).fill("CLAUDE");
  assert.equal(await rows.count(), 1);
  await main.getByRole("searchbox", { name: "搜索项目规则" }).fill("");
  check("search and empty states only use the selected scope");
  await main.getByRole("button", { name: "编辑 AGENTS", exact: true }).click();
  const dialog = page.getByRole("dialog");
  assert(
    (await dialog.locator(".rule-form-scope").textContent()).includes("/projects/Lumo-mobile"),
  );
  await dialog.getByRole("textbox", { name: "规则内容" }).fill("只修改移动项目的规则");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const edited = (await lastCall("write_workspace_file")).args;
  assert.equal(edited.cwd, "/projects/Lumo-mobile");
  assert.equal(edited.path, "/projects/Lumo-mobile/AGENTS.md");
  assert(edited.content.includes("只修改移动项目的规则"));
  check("edit uses the owning project directory and original path");
  await main.getByRole("button", { name: "添加", exact: true }).click();
  await dialog.getByRole("textbox", { name: "规则名称" }).fill("项目新增规则");
  await dialog.getByRole("textbox", { name: "规则内容" }).fill("仅用于当前项目");
  await page.evaluate(() => (window.__failNext = "create_resource"));
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "测试写入失败，请重试" }).waitFor();
  assert.equal(await dialog.getByRole("alert").count(), 1);
  await page.screenshot({ animations: "disabled", path: join(output, `save-error-${engine}.png`) });
  await page.getByRole("alert").getByRole("button", { name: "关闭提示" }).click();
  assert.equal(
    await dialog.getByRole("textbox", { name: "规则内容" }).inputValue(),
    "仅用于当前项目",
  );
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await lastCall("create_resource")).args.cwd, "/projects/Lumo-mobile");
  await main.getByText("项目新增规则", { exact: true }).waitFor();
  check("create writes to selected project and a failed save retains entered content for retry");
  await page.evaluate(() => (window.__holdPicker = true));
  await main.getByRole("button", { name: "导入", exact: true }).click();
  await page.waitForFunction(() => !!window.__pickResolve);
  await page.getByRole("tab", { name: "全局规则", exact: true }).click();
  await settle();
  await page.evaluate(() => {
    window.__holdPicker = false;
    window.__pickResolve(["/imports/团队规范.md"]);
  });
  await page.waitForFunction(() => window.__calls.some((c) => c.command === "import_resource"));
  assert.equal((await lastCall("import_resource")).args.cwd, "/projects/Lumo-mobile");
  assert.equal(await main.getByText("团队规范", { exact: true }).count(), 0);
  await page.getByRole("tab", { name: "项目规则", exact: true }).click();
  await settle();
  await main.getByText("团队规范", { exact: true }).waitFor();
  check("import captures the destination before awaiting the picker even when scope changes");
  await main.getByRole("button", { name: "移除 AGENTS", exact: true }).click();
  assert((await dialog.textContent()).includes("/projects/Lumo-mobile/AGENTS.md"));
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await lastCall("remove_resource"), undefined);
  await main.getByRole("button", { name: "移除 AGENTS", exact: true }).click();
  await dialog.getByRole("button", { name: "确认移除", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await lastCall("remove_resource")).args.cwd, "/projects/Lumo-mobile");
  await pick("/projects/Lumo");
  await main.getByText("AGENTS", { exact: true }).waitFor();
  check(
    "remove confirms scope and path, respects cancellation and preserves the other project's rule",
  );
  await pick("未关联项目");
  assert.equal(await rows.count(), 1);
  assert.equal(await main.getByRole("button", { name: "添加", exact: true }).isDisabled(), true);
  assert.equal(
    await main.getByRole("button", { name: "编辑 旧项目规则", exact: true }).isDisabled(),
    true,
  );
  check(
    "unassociated project rules remain separate from global and require adding the project before writing",
  );
  await page.getByRole("tab", { name: "全局规则", exact: true }).click();
  await settle();
  await page.evaluate(() => window.__qa.open("/projects/Lumo/.lumo/rules/前端规范.md"));
  await dialog.waitFor();
  await selected("项目规则");
  assert.equal(await dialog.getByRole("textbox", { name: "规则名称" }).inputValue(), "前端规范");
  assert((await dialog.locator(".rule-form-scope").textContent()).includes("/projects/Lumo"));
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  check("global search deep links select the owning tab and project before editing");
  await page.getByRole("tab", { name: "全局规则", exact: true }).click();
  await settle();
  await main.getByRole("button", { name: "添加", exact: true }).click();
  await dialog.getByRole("textbox", { name: "规则名称" }).fill("新的全局规则");
  await dialog.getByRole("textbox", { name: "规则内容" }).fill("适用于所有会话");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await lastCall("create_resource")).args.cwd, undefined);
  check("global creation preserves the original global destination");
  await page.getByRole("tab", { name: "全局规则", exact: true }).focus();
  await page.keyboard.press("End");
  await settle();
  await selected("项目规则");
  await page.keyboard.press("Home");
  await settle();
  await selected("全局规则");
  check("Home and End support tab keyboard navigation");
  for (const width of [1280, 840, 600]) {
    await page.setViewportSize({ width, height: 800 });
    await page.getByRole("tab", { name: "项目规则", exact: true }).click();
    await settle();
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => window.__qa.theme(value), theme);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
      assert.equal(await main.evaluate((node) => node.scrollWidth > node.clientWidth), false);
      await page.screenshot({
        animations: "disabled",
        path: join(output, `project-${width}-${theme}-${engine}.png`),
      });
    }
  }
  check("light/dark and 1280/840/600px layouts do not overflow");
  await page.evaluate(() => {
    const s = window.__qa.hub.getState();
    s.update({
      resources: s.resources.filter((r) => r.path.startsWith("/fixture/global/")),
      workspaces: [],
    });
  });
  await page.getByText("还没有项目", { exact: true }).waitFor();
  assert.equal(await main.getByRole("button", { name: "导入", exact: true }).isDisabled(), true);
  check("no-project empty state gives a clear next step and disables project writes");
  assert.deepEqual(errors, []);
  check("no page script errors");
  passed = true;
  const video = page.video();
  await context.close();
  context = null;
  await rename(await video.path(), join(output, `rule-tabs-${engine}.webm`));
} catch (error) {
  errors.push(String(error.stack || error));
} finally {
  await context?.close();
  await browser.close();
  await writeFile(
    join(output, `ui-result-${engine}.json`),
    JSON.stringify({ passed, engine, checks, errors, url, site }, null, 2) + "\n",
  );
  console.log(JSON.stringify({ passed, engine, checks: checks.length, errors }));
  if (!process.argv.includes("--serve") || !passed) await new Promise((done) => server.close(done));
}
if (!passed) process.exitCode = 1;
