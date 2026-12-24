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
const output = resolve(arg("--output", "work/qa/resource-scopes"));
const tempRoot = arg("--temp-root", tmpdir());
await mkdir(output, { recursive: true });
await mkdir(tempRoot, { recursive: true });
const temporary = await mkdtemp(join(tempRoot, "resource-scopes-"));
const site = resolve(arg("--site", join(temporary, "site")));
const checks = [],
  errors = [];
const source = `
import React from 'react';import{createRoot}from'react-dom/client';
import{SettingsPage}from'./components/Management';import{useHub}from'./lib/store';
import'./styles.less';import'./theme.less';import'../../../packages/ui/style.less';
const projects=[{id:'a',name:'Lumo',path:'/projects/Lumo'},{id:'b',name:'Lumo',path:'/projects/Lumo-mobile'},{id:'nested',name:'浏览器插件',path:'/projects/Lumo/packages/browser'}],library='/fixture/global';
const relative=(kind,name,global)=> (global?'':'.lumo/')+({rule:'rules/'+name+'.md',skill:'skills/'+name+'/SKILL.md',mcp:'mcp/'+name+'.json',knowledge:'knowledge/'+name+'.json'})[kind];
window.__files=[];
for(const kind of ['rule','skill','mcp','knowledge']) for(const [root,name,global] of [[library,'全局资源',true],[projects[0].path,'项目资源',false],[projects[1].path,'项目资源',false],[projects[2].path,'嵌套项目资源',false],['/old/project','旧项目资源',false]]) {
 const path=root+'/'+relative(kind,name,global),content=kind==='mcp'?JSON.stringify({mcpServers:{[name]:{command:'node',args:['qa']}}}):kind==='skill'?'---\\nname: '+name+'\\ndescription: 测试技能\\n---\\n\\n验收内容':'# '+name;
 window.__files.push({root,resource:{id:path,path,name,content,kind,enabled:true}});
}
window.__pickedPaths=['/imports/导入的资源.md'];
useHub.setState({libraryRoot:library,activeWorkspace:'a',workspaces:projects,resources:window.__files.filter(f=>f.root!==projects[1].path&&f.root!==projects[2].path).map(f=>f.resource),settingsTarget:{tab:'skill'}});
window.__qa={hub:useHub,open(tab,id){useHub.getState().update({settingsTarget:{tab,itemId:id}})},theme(value){document.documentElement.dataset.theme=value;document.documentElement.classList.toggle('dark',value==='dark')}};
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
 if(command==='pick_skill_sources')return window.__holdPicker?new Promise(resolve=>window.__pickResolve=resolve):window.__pickedPaths;
 if(command==='create_resource'||command==='import_resource'){
  const root=args.cwd||'/fixture/global',name=args.name||(args.path.split('/').pop().replace(/\\.md$/,'')),kind=args.kind;
  const relative={rule:'rules/'+name+'.md',skill:'skills/'+name+'/SKILL.md',mcp:'mcp/'+name+'.json'}[kind];
  const path=root+(args.cwd?'/.lumo/':'/')+relative;
  if(window.__files.some(f=>f.resource.path===path))throw Error('同名资源已存在');
  const resource={id:path,path,name,content:args.content||'# 导入内容',kind,enabled:true};window.__files.push({root,resource});return command==='import_resource'?resource:undefined;
 }
 if(command==='save_knowledge'){
  const existing=window.__files.find(f=>f.resource.path===args.path),root=existing?.root||args.cwd||'/fixture/global',path=args.path||root+(args.cwd?'/.lumo/':'/')+'knowledge/'+crypto.randomUUID()+'.json';
  const resource={id:path,path,name:args.name,content:JSON.stringify({lumoKnowledge:1,name:args.name,sources:args.sources,documents:1,chunks:2,indexedAt:1,warnings:[]}),kind:'knowledge',enabled:true};
  window.__files=window.__files.filter(f=>f.resource.path!==path);window.__files.push({root,resource});return resource;
 }
 if(command==='search_knowledge'){
  if(window.__holdKnowledgeSearch)await new Promise(resolve=>window.__finishKnowledgeSearch=resolve);
  return{results:args.paths.map(path=>({id:path,title:'命中知识 '+args.query,source:path,position:1,text:'当前范围的检索内容',retrieval:['fulltext']})),mode:'fulltext'};
 }
 if(command==='write_workspace_file'){const f=window.__files.find(f=>f.resource.path===args.path);if(!f)throw Error('missing file');f.resource={...f.resource,content:args.content};return;}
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
  const main = page.locator(".settings-page-body"),
    dialog = page.getByRole("dialog");
  const check = (name) => {
    checks.push({ name, passed: true });
    console.log("PASS " + name);
  };
  const settle = () =>
    page.waitForFunction(
      () => document.querySelector('[role="tabpanel"]')?.getAttribute("aria-busy") === "false",
    );
  const pick = async (path) => {
    await main.getByRole("combobox", { name: "所属项目", exact: true }).click();
    await page
      .getByRole("option")
      .filter({ has: page.getByText(path, { exact: true }) })
      .click();
    await settle();
  };
  const lastCall = (command) =>
    page.evaluate((command) => window.__calls.filter((c) => c.command === command).at(-1), command);
  const open = async (kind) => {
    await page.evaluate((kind) => window.__qa.open(kind), kind);
    await settle();
  };
  const selected = async (name) =>
    assert.equal(
      await main
        .getByRole("tab", { name, exact: true, includeHidden: true })
        .getAttribute("aria-selected"),
      "true",
    );
  await page.goto(url);
  await settle();
  for (const [kind, label] of [
    ["skill", "Skills"],
    ["mcp", "MCP 工具"],
    ["knowledge", "知识库"],
    ["rule", "规则"],
  ]) {
    await open(kind);
    await selected("全局" + label);
    const rows = main.locator(kind === "mcp" ? ".mcp-card" : ".resource-item");
    assert.equal(await rows.count(), 1);
    assert((await rows.textContent()).includes("全局资源"));
    assert(!(await rows.textContent()).includes("项目资源"));
    if (kind === "knowledge") {
      const panel = main.getByRole("tabpanel", { name: "全局知识库", exact: true });
      const search = panel.getByRole("searchbox", { name: "搜索全局知识库", exact: true });
      await search.focus();
      assert.equal(await panel.locator("input").count(), 1);
      assert.deepEqual(
        await search.evaluate((input) => {
          const style = getComputedStyle(input);
          return {
            focused: document.activeElement === input,
            border: style.borderWidth,
            shadow: style.boxShadow,
            outline: style.outlineStyle,
            appearance: style.appearance,
          };
        }),
        { focused: true, border: "0px", shadow: "none", outline: "none", appearance: "none" },
      );
      check("知识库: the single global search field adds no extra border or shadow on focus");
    }
    await page.screenshot({
      animations: "disabled",
      path: join(output, `${kind}-global-${engine}.png`),
    });
    await main.getByRole("tab", { name: "全局" + label, exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await settle();
    await selected("项目" + label);
    assert.equal(await rows.count(), 1);
    assert((await rows.textContent()).includes("项目资源"));
    assert(!(await main.locator(".rule-project-scope").textContent()).includes("/projects/Lumo"));
    const scopeSelect = main.locator(
      ".resource-scope-panel.project .rule-project-scope .select-trigger",
    );
    const scopeSearch = main.locator(
      ".resource-scope-panel.project > .management-toolbar .management-search",
    );
    if (await scopeSearch.count()) {
      const selectBounds = await scopeSelect.boundingBox();
      const searchBounds = await scopeSearch.boundingBox();
      assert(selectBounds && searchBounds);
      assert(Math.abs(selectBounds.y - searchBounds.y) < 4);
    }
    assert.equal(await page.evaluate(() => window.__qa.hub.getState().activeWorkspace), "a");
    await pick("/projects/Lumo-mobile");
    assert.equal(await rows.count(), 1);
    assert((await rows.textContent()).includes("项目资源"));
    await pick("/projects/Lumo/packages/browser");
    assert((await rows.textContent()).includes("嵌套项目资源"));
    await page.screenshot({
      animations: "disabled",
      path: join(output, `${kind}-project-${engine}.png`),
    });
    check(
      `${label}: global/project tabs, keyboard navigation, same-name and nested project isolation`,
    );
    await pick("未关联项目");
    assert.equal(await rows.count(), 1);
    assert.equal(await main.getByRole("button", { name: "添加", exact: true }).isDisabled(), true);
    const edit = main.getByRole("button", {
      name: kind === "knowledge" ? "编辑" : "编辑 旧项目资源",
      exact: true,
    });
    assert.equal(await edit.isDisabled(), true);
    check(`${label}: unassociated resources never appear as global and cannot be written`);
    await pick("/projects/Lumo-mobile");
    await main.getByRole("button", { name: "添加", exact: true }).click();
    assert((await dialog.textContent()).includes("/projects/Lumo-mobile"));
    if (kind === "mcp") {
      await dialog.getByRole("textbox", { name: "MCP 服务名称" }).fill("新项目服务");
      await dialog.getByRole("textbox", { name: "MCP 启动命令" }).fill("node");
    } else if (kind === "knowledge") {
      await dialog.getByRole("textbox", { name: "知识库名称" }).fill("新项目知识");
      await dialog.getByRole("combobox", { name: "来源 1 类型", exact: true }).click();
      await page.getByRole("option", { name: "手动内容", exact: true }).click();
      await dialog.getByRole("textbox", { name: "来源 1 内容" }).fill("这是项目专用知识");
    } else {
      await dialog
        .getByRole("textbox", { name: kind === "skill" ? "Skill名称" : "规则名称" })
        .fill("新项目资源");
      if (kind === "skill")
        await dialog.getByRole("textbox", { name: "Skill 说明" }).fill("项目专用技能");
      await dialog
        .getByRole("textbox", { name: kind === "skill" ? "Skill内容" : "规则内容" })
        .fill("项目专用执行指引");
    }
    await dialog
      .getByRole("button", { name: kind === "knowledge" ? "保存并解析" : "保存", exact: true })
      .click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      (await lastCall(kind === "knowledge" ? "save_knowledge" : "create_resource")).args.cwd,
      "/projects/Lumo-mobile",
    );
    assert.equal(await rows.count(), 2);
    check(`${label}: creation writes to the selected project`);
    if (kind === "knowledge") {
      const searchbox = main.getByRole("searchbox", { name: "搜索项目知识库", exact: true });
      const submit = main.getByRole("button", { name: "检索", exact: true });
      const results = main.getByRole("region", { name: "知识库检索结果" });
      assert.equal(await main.locator("input").count(), 1);
      await searchbox.fill("新项目知识");
      assert.equal(await rows.count(), 1);
      await searchbox.fill("专用知识");
      assert.equal(await rows.count(), 0);
      assert.equal(await lastCall("search_knowledge"), undefined);
      await searchbox.press("Enter");
      await results.waitFor();
      const call = await lastCall("search_knowledge");
      assert.equal(call.args.cwd, "/projects/Lumo-mobile");
      assert.equal(call.args.paths.length, 2);
      assert(call.args.paths.every((path) => path.startsWith("/projects/Lumo-mobile/")));
      assert.equal(call.args.query, "专用知识");
      await pick("/projects/Lumo");
      assert.equal(await results.count(), 0);
      assert.equal(await searchbox.inputValue(), "");
      check(
        "知识库: one input filters names, submits content search across the chosen scope, and resets on project changes",
      );

      await page.evaluate(() => (window.__holdKnowledgeSearch = true));
      await searchbox.fill("第一个关键词");
      await submit.click();
      await page.waitForFunction(() => typeof window.__finishKnowledgeSearch === "function");
      await searchbox.fill("第二个关键词");
      assert.equal(await results.count(), 0);
      assert.equal((await lastCall("search_knowledge")).args.query, "第一个关键词");
      assert(await submit.isEnabled(), "a stale search must not block the new query");
      await page.evaluate(() => (window.__holdKnowledgeSearch = false));
      await searchbox.press("Enter");
      await results.getByText("命中知识 第二个关键词").first().waitFor();
      await page.evaluate(() => window.__finishKnowledgeSearch());
      assert(!(await results.innerText()).includes("第一个关键词"));
      await main.getByRole("button", { name: "清除搜索", exact: true }).click();
      assert.equal(await searchbox.inputValue(), "");
      assert.equal((await lastCall("search_knowledge")).args.query, "第二个关键词");
      assert.equal(await results.count(), 0);
      check("知识库: a new query can finish before a pending search without stale results");

      await searchbox.fill("项目资源");
      await searchbox.press("Enter");
      await results.waitFor();
      await main.getByTitle("更新 项目资源 索引", { exact: true }).click();
      await results.waitFor({ state: "hidden" });
      assert.equal(await searchbox.inputValue(), "项目资源");
      check("知识库: refreshing an index clears old hits and keeps the search text");
    }
    if (kind === "skill" || kind === "knowledge") {
      await pick("/projects/Lumo-mobile");
      await page.evaluate(() => {
        window.__holdPicker = true;
      });
      await main
        .getByRole("button", { name: kind === "skill" ? "导入" : "导入文档", exact: true })
        .click();
      await page.waitForFunction(() => typeof window.__pickResolve === "function");
      await main.getByRole("tab", { name: "全局" + label, exact: true }).click();
      await settle();
      await page.evaluate(() => {
        window.__holdPicker = false;
        window.__pickResolve(["/imports/导入的资源.md"]);
        window.__pickResolve = null;
      });
      await page.waitForFunction(
        (kind) =>
          window.__calls.some(
            (c) =>
              c.command === (kind === "skill" ? "import_resource" : "save_knowledge") &&
              c.args.cwd === "/projects/Lumo-mobile" &&
              (kind === "skill" || c.args.name === "导入的资源"),
          ),
        kind,
      );
      assert.equal(
        (await lastCall(kind === "skill" ? "import_resource" : "save_knowledge")).args.cwd,
        "/projects/Lumo-mobile",
      );
      await pickScopeProject();
      check(
        `${label}: import captures its destination before the file picker even when tabs change`,
      );
    }
    async function pickScopeProject() {
      await main.getByRole("tab", { name: "项目" + label, exact: true }).click();
      await settle();
      await pick("/projects/Lumo");
    }
    await pickScopeProject();
    const target = await page.evaluate(
      (kind) =>
        window.__files.find(
          (f) =>
            f.root === "/projects/Lumo-mobile" &&
            f.resource.kind === kind &&
            f.resource.name === "项目资源",
        ).resource.id,
      kind,
    );
    await page.evaluate(({ kind, target }) => window.__qa.open(kind, target), { kind, target });
    await dialog.waitFor();
    await selected("项目" + label);
    assert((await dialog.textContent()).includes("/projects/Lumo-mobile"));
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    check(`${label}: deep links open the owning project and editor`);
    if (kind !== "knowledge") {
      await main.getByRole("button", { name: "移除 项目资源", exact: true }).click();
      assert((await dialog.textContent()).includes("/projects/Lumo-mobile/"));
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await main.getByRole("button", { name: "移除 项目资源", exact: true }).click();
      await dialog.getByRole("button", { name: "确认移除", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await lastCall("remove_resource")).args.cwd, "/projects/Lumo-mobile");
      await pick("/projects/Lumo");
      assert((await rows.textContent()).includes("项目资源"));
      check(
        `${label}: removal confirms scope and preserves other projects' identically named resources`,
      );
    }
    for (const width of [1280, 600])
      for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate((value) => window.__qa.theme(value), theme);
        assert.equal(await main.evaluate((node) => node.scrollWidth > node.clientWidth), false);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        await page.screenshot({
          animations: "disabled",
          path: join(output, `${kind}-${width}-${theme}-${engine}.png`),
        });
      }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => window.__qa.theme("light"));
    check(`${label}: light/dark 1280px and 600px layouts remain within the window`);
  }
  assert.deepEqual(errors, []);
  check("no page script errors");
  passed = true;
  const video = page.video();
  await context.close();
  context = null;
  await rename(await video.path(), join(output, `resource-scopes-${engine}.webm`));
} catch (error) {
  errors.push(String(error.stack || error));
} finally {
  await context?.close();
  await browser.close();
  await writeFile(
    join(output, `ui-result-${engine}.json`),
    JSON.stringify(
      {
        passed,
        engine,
        checks,
        errors,
        limitations: [
          "UI uses the production React components with a fixture IPC bridge; native disk writes are verified separately.",
        ],
      },
      null,
      2,
    ) + "\n",
  );
  console.log(JSON.stringify({ passed, engine, checks: checks.length, errors }));
  await new Promise((done) => server.close(done));
}
if (!passed) process.exitCode = 1;
