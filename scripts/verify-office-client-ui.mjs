import { build } from "vite";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/office-client-qa");
await mkdir(output, { recursive: true });
const fixture = JSON.parse(await readFile("work/office-qa/fixture.json"));
const manifest = JSON.parse(await readFile("plugins/office/lumo.plugin.json"));
const plugin = {
  id: manifest.id,
  manifest,
  enabled: true,
  panelHtml: await readFile("plugins/office/panel.html", "utf8"),
  script: await readFile("plugins/office/index.js", "utf8"),
};
const source = `import React from'react';import{createRoot}from'react-dom/client';import{ToolPanel}from'./components/Tools';import{useHub}from'./lib/store';import{useToolDock}from'./lib/tool-dock';import'./styles.less';import'./theme.less';const fixture=${JSON.stringify(fixture)};useHub.setState({ready:true,init:async()=>{},save:async()=>{},roles:fixture.roles,agents:[{id:'qa',name:'验收',command:'qa',protocol:'codex',args:[],env:{},description:'',color:'#aaa'}],plugins:[${JSON.stringify(plugin)}],sessions:[{...fixture.session,agentId:'qa',workspaceId:'',profileId:'',nativeIds:{}}],activeSession:fixture.session.id,page:'workbench',tool:'files',pluginId:'lumo.office',pluginSurface:'tool'});window.__qa={hub:useHub,dock:useToolDock};createRoot(document.getElementById('root')).render(<div className="app-tools" style={{height:'100vh',width:'100vw'}}><ToolPanel activeTab="browser"/></div>);`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "office-client-qa",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    const file = join(output, path === "/" ? "index.html" : path);
    if (!file.startsWith(output + "/")) throw Error("bad path");
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)] ||
        "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
    headless: true,
    channel: "chrome",
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  }),
  page = await browser.newPage({ viewport: { width: 1150, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  const f = page.frameLocator('iframe[title="协作办公室"]');
  await f.getByRole("heading", { name: "协作办公室", exact: true }).waitFor();
  await f.locator("canvas").waitFor();
  assert.equal(await page.getByText("协作工作流", { exact: true }).count(), 0);
  await page.screenshot({ path: resolve(output, "client-installed-tool.png") });
  await page.evaluate(() => {
    const s = window.__qa.hub.getState();
    s.update({ plugins: s.plugins.map((p) => ({ ...p, enabled: false })) });
  });
  await page.locator('iframe[title="协作办公室"]').waitFor({ state: "detached" });
  await page.evaluate(() => {
    const s = window.__qa.hub.getState();
    s.update({ tool: "browser", pluginId: "", pluginSurface: "" });
    window.__qa.dock.getState().open("browser");
  });
  await page.getByRole("button", { name: "浏览器", exact: true }).count();
  assert.equal(await page.getByRole("button", { name: "协作办公室", exact: true }).count(), 0);
  assert.equal(await page.getByText("协作工作流", { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "Production ToolPanel restores requested optional plugin on session initialization",
          "Office opens inside production PluginHost",
          "Disabled plugin unmounts and entry disappears",
          "Built-in visualization absent",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log("PASS production tool integration");
} catch (e) {
  await page.screenshot({ path: resolve(output, "failure.png") });
  await writeFile(
    resolve(output, "failure.json"),
    JSON.stringify({
      error: String(e.stack),
      body: await page.locator("body").innerText(),
      errors,
    }),
  );
  throw e;
} finally {
  await browser.close();
  server.close();
}
