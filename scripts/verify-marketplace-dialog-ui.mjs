import { build } from "vite";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/deploy/marketplace-dialog-ui");
const source = `import React from'react';import{createRoot}from'react-dom/client';import{Marketplace}from'./components/Marketplace';import{PluginPermissions}from'./components/PluginPermissions';import{SettingsPage}from'./components/Management';import{useHub}from'./lib/store';import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
const manifest={id:'qa.plugin',name:'知识空间',version:'1.0.1',description:'把文档、网页和想法连接起来，检索知识并追溯来源。',permissions:['knowledge.read','knowledge.write','storage','composer.write','execution.read','execution.history','workspace.read','figma.read']};const release={id:'qa.plugin',packageName:'@lumo-app/knowledge-studio',version:'1.0.1',official:true,manifest,author:'管理员',notes:'优化知识检索与插件更新体验。'};const old={id:release.id,enabled:true,manifest:{...manifest,version:'1.0.0'},path:'/tmp/isolated-plugin-fixture'};const tasks=new Map();let installs=0,pending,catalogPending;let catalogDelay=true;const root=createRoot(document.getElementById('root'));
const skydiveManifest={id:'lumo.skydive',name:'Skydive',version:'0.1.6',description:'语音控制桌面应用。',permissions:['computer.control','skydive.voice']};
const skydive={id:skydiveManifest.id,packageName:'@lumo-app/skydive',version:skydiveManifest.version,official:true,manifest:skydiveManifest,author:'Lumo'};
let catalogRelease=release;
const notifications=[];
useHub.setState({plugins:[old],page:'management',save:async()=>{},notify:message=>notifications.push(message)});
window.__marketInvoke=async(command,args)=>{if(command==='marketplace_catalog'){if(catalogDelay)return new Promise(resolve=>catalogPending=()=>resolve({plugins:[catalogRelease]}));return{plugins:[catalogRelease]};}if(command==='marketplace_install'){installs++;tasks.set(args.taskId,{id:args.taskId,phase:'downloading',detail:'正在从 npm 下载并校验插件。',cancelRequested:false,logs:''});return new Promise((resolve,reject)=>pending={resolve,reject,id:args.taskId});}if(command==='installation_task')return tasks.get(args.taskId)||null;if(command==='cancel_installation'){const task={...tasks.get(args.taskId),phase:'cancelled',cancelRequested:true,detail:'安装已取消'};tasks.set(args.taskId,task);pending.reject(Error('安装已取消'));return task;}throw Error('Unexpected IPC: '+command)};
const permissions=()=>{const plugin=useHub.getState().plugins[0];root.render(<PluginPermissions plugin={plugin} onClose={()=>root.render(<div>已安装插件</div>)} onChangeEnabled={enabled=>useHub.setState({plugins:[{...plugin,enabled}]})}/>);};
window.marketQa={
  permissionUpdate:()=>{manifest.permissions=[...manifest.permissions,'deploy.read'];useHub.setState({plugins:[old]});root.render(<Marketplace key="permission-update" onInstalled={permissions}/>);},
  newInstall:()=>{catalogRelease=release;useHub.setState({plugins:[]});root.render(<Marketplace key="new-install" onInstalled={permissions}/>);},
  skydiveInstall:()=>{catalogRelease=skydive;useHub.setState({plugins:[],page:'management',settingsTarget:{tab:'plugins',view:'market'}});root.render(<SettingsPage/>);},
  complete:()=>{tasks.set(pending.id,{...tasks.get(pending.id),phase:'succeeded',detail:'安装完成'});pending.resolve({...old,id:catalogRelease.id,enabled:false,manifest:catalogRelease.manifest});},
  notifications:()=>notifications,
  permissions,releaseCatalog:()=>{catalogDelay=false;catalogPending();},delayCatalog:()=>catalogDelay=true,installs:()=>installs,fail:()=>{tasks.set(pending.id,{...tasks.get(pending.id),phase:'failed',detail:'下载连接已断开，请重试。'});pending.reject(Error('下载连接已断开，请重试。'));},page:p=>useHub.setState({page:p}),unmount:()=>root.render(<div>其他管理页面</div>),plugins:()=>useHub.getState().plugins
};
root.render(<div style={{padding:24,maxWidth:1000,margin:'0 auto'}}><Marketplace/></div>);`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "marketplace-dialog-entry",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code.replace(
            "if (desktop) {",
            "if ((globalThis as any).__marketInvoke) return (globalThis as any).__marketInvoke(command, args); if (desktop) {",
          );
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = join(output, path === "/" ? "index.html" : path);
    if (!file.startsWith(output + "/")) throw Error();
    const data = await readFile(file);
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shots = resolve("work/deploy/screenshots");
await mkdir(shots, { recursive: true });
async function checkBounds() {
  const bounds = await page.getByRole("dialog").boundingBox(),
    viewport = page.viewportSize();
  assert(
    bounds &&
      bounds.x >= 15 &&
      bounds.y >= 15 &&
      bounds.x + bounds.width <= viewport.width - 15 &&
      bounds.y + bounds.height <= viewport.height - 15,
    "dialog escaped viewport",
  );
  const footer = await page.locator(".plugin-install-footer").boundingBox();
  assert(footer.y + footer.height <= viewport.height - 15, "footer inaccessible");
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "horizontal overflow",
  );
}
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByRole("status").filter({ hasText: "正在加载插件" }).waitFor();
  const checkLoading = async () => {
    const r = await page.locator(".marketplace-results").boundingBox(),
      l = await page.locator(".marketplace-loading").boundingBox();
    assert(r && l);
    assert(
      Math.abs(l.x + l.width / 2 - (r.x + r.width / 2)) < 1 &&
        Math.abs(l.y + l.height / 2 - (r.y + r.height / 2)) < 1,
      "loading not centered over results",
    );
    assert.equal(await page.locator(".marketplace-results").getAttribute("aria-busy"), "true");
  };
  await checkLoading();
  await page.screenshot({ path: join(shots, "marketplace-initial-loading.png") });
  await page.evaluate(() => window.marketQa.releaseCatalog());
  await page.getByRole("button", { name: "更新", exact: true }).waitFor();
  const before = await page.locator(".marketplace-grid").boundingBox();
  await page.evaluate(() => window.marketQa.delayCatalog());
  await page.getByRole("button", { name: "检查更新", exact: true }).click();
  await checkLoading();
  assert.deepEqual(
    await page.locator(".marketplace-grid").boundingBox(),
    before,
    "refresh moved existing cards",
  );
  assert.equal(await page.locator(".marketplace-results > div[inert]").count(), 1);
  await page.screenshot({ path: join(shots, "marketplace-refresh-overlay.png") });
  await page.evaluate(() => window.marketQa.releaseCatalog());
  await page.locator(".marketplace-loading").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await page.getByRole("dialog", { name: "更新插件", exact: true }).waitFor();
  assert.equal(await page.locator(".marketplace-review").count(), 0);
  assert.equal(
    await page.locator(".marketplace .plugin-install-dialog").count(),
    0,
    "dialog not portaled",
  );
  await page.getByText("知识空间 · 1.0.0 → 1.0.1", { exact: true }).waitFor();
  await checkBounds();
  await page.screenshot({ path: join(shots, "marketplace-update-dialog-light.png") });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.textContent === "更新");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 720 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await checkBounds();
  await page.screenshot({ path: join(shots, "marketplace-update-dialog-narrow-dark.png") });
  await page.getByRole("button", { name: "确认下载", exact: true }).click();
  await page.getByRole("button", { name: "正在更新", exact: true }).waitFor();
  assert(await page.getByRole("button", { name: "正在更新", exact: true }).isDisabled());
  await page.getByRole("button", { name: "关闭插件安装窗口", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "查看进度", exact: true }).click();
  await page.getByText("正在下载", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => window.marketQa.installs()),
    1,
    "reopen duplicated download",
  );
  await page.getByRole("button", { name: "取消更新", exact: true }).click();
  await page.getByRole("button", { name: "重试下载", exact: true }).waitFor();
  await page.getByRole("button", { name: "重试下载", exact: true }).click();
  await page.getByRole("button", { name: "正在更新", exact: true }).waitFor();
  await page.evaluate(() => window.marketQa.fail());
  await page.getByRole("alert").filter({ hasText: "下载连接已断开" }).first().waitFor();
  assert.equal(
    await page.locator(".marketplace > .form-error").count(),
    0,
    "installation error leaked below list",
  );
  await checkBounds();
  await page.screenshot({ path: join(shots, "marketplace-update-dialog-error.png") });
  await page.getByRole("button", { name: "重试下载", exact: true }).click();
  await page.getByRole("button", { name: "正在更新", exact: true }).waitFor();
  await page.evaluate(() => window.marketQa.complete());
  await page.getByText("更新完成", { exact: true }).waitFor();
  assert.equal(
    (await page.evaluate(() => window.marketQa.plugins()))[0].enabled,
    true,
    "update reset enabled state",
  );
  await page.getByRole("button", { name: "完成", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.reload();
  await page.locator(".marketplace-loading").waitFor();
  await page.evaluate(() => window.marketQa.releaseCatalog());
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await page.evaluate(() => window.marketQa.page("settings"));
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await page.evaluate(() => window.marketQa.unmount());
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.evaluate(() => window.marketQa.newInstall());
  await page.getByRole("button", { name: "安装", exact: true }).click();
  await page.getByRole("button", { name: "确认下载", exact: true }).click();
  await page.getByRole("button", { name: "正在安装", exact: true }).waitFor();
  await page.evaluate(() => window.marketQa.complete());
  await page.getByRole("button", { name: "查看权限并启用", exact: true }).waitFor();
  assert.equal(
    (await page.evaluate(() => window.marketQa.plugins()))[0].enabled,
    false,
    "install granted permissions before consent",
  );
  await page.getByRole("button", { name: "查看权限并启用", exact: true }).click();
  await page.getByRole("dialog", { name: "插件权限", exact: true }).waitFor();
  await page.getByRole("button", { name: "确认权限并启用", exact: true }).click();
  assert.equal((await page.evaluate(() => window.marketQa.plugins()))[0].enabled, true);
  await page.evaluate(() => window.marketQa.permissions());
  await page.getByRole("button", { name: "停用插件", exact: true }).click();
  assert.equal((await page.evaluate(() => window.marketQa.plugins()))[0].enabled, false);
  await page.evaluate(() => window.marketQa.permissionUpdate());
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await page.getByRole("button", { name: "确认下载", exact: true }).click();
  await page.getByRole("button", { name: "正在更新", exact: true }).waitFor();
  await page.evaluate(() => window.marketQa.complete());
  await page.getByRole("button", { name: "查看权限并启用", exact: true }).waitFor();
  assert.equal(
    (await page.evaluate(() => window.marketQa.plugins()))[0].enabled,
    false,
    "new permissions were automatically granted on update",
  );
  await page.getByRole("button", { name: "查看权限并启用", exact: true }).click();
  await page.getByText("查看全局服务器、部署环境和当前会话的执行记录", { exact: true }).waitFor();
  await page.getByRole("button", { name: "确认权限并启用", exact: true }).click();
  assert.equal((await page.evaluate(() => window.marketQa.plugins()))[0].enabled, true);

  await page.setViewportSize({ width: 1200, height: 900 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    window.marketQa.skydiveInstall();
  });
  await page.getByRole("button", { name: "安装", exact: true }).click();
  const installDialog = page.getByRole("dialog", { name: "安装插件" });
  await installDialog.getByText("Skydive · 0.1.6", { exact: true }).waitFor();
  await installDialog.getByRole("button", { name: "确认下载", exact: true }).click();
  await installDialog.getByRole("button", { name: "正在安装", exact: true }).waitFor();
  await page.evaluate(() => window.marketQa.complete());
  await installDialog.getByRole("status").getByText("安装完成", { exact: true }).waitFor();
  await installDialog.getByText("请确认插件权限后启用。", { exact: true }).waitFor();
  const done = installDialog.getByRole("button", { name: "完成", exact: true });
  await done.waitFor();
  assert.equal(await installDialog.locator(".plugin-install-body > *").count(), 1);
  assert.equal(await installDialog.locator(".plugin-install-footer > button").count(), 1);
  assert.equal((await page.evaluate(() => window.marketQa.plugins()))[0].enabled, false);
  assert.deepEqual(await page.evaluate(() => window.marketQa.notifications()), []);
  await checkBounds();
  await page.screenshot({ path: join(shots, "marketplace-skydive-installed.png") });
  await done.click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("tab", { name: /已安装/ }).click();
  await page.getByRole("button", { name: "权限与设置", exact: true }).click();
  await page
    .getByRole("dialog", { name: "插件权限与设置" })
    .getByRole("switch", {
      name: "仅后台执行",
    })
    .waitFor();

  await page.evaluate(() => window.marketQa.newInstall());
  await page.getByRole("button", { name: "安装", exact: true }).click();
  await page.getByRole("button", { name: "确认下载", exact: true }).click();
  await page.getByRole("button", { name: "正在安装", exact: true }).waitFor();
  await page.getByRole("button", { name: "关闭插件安装窗口", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.evaluate(() => window.marketQa.complete());
  await page.waitForFunction(() => window.marketQa.notifications().length === 1);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    engine: "Chrome production React UI with controlled native IPC fixture",
    initialLoadingCentered: true,
    refreshOverlayPreservesLayout: true,
    loadingRegionInert: true,
    permissionExpansionRequiresConsent: true,
    postInstallPermissionGuidance: true,
    installDisabledUntilConsent: true,
    permissionEnableAndRevoke: true,
    modalNotInline: true,
    versionAndPermissionReview: true,
    focusReturn: true,
    narrowAndDark: true,
    closeAndReopenDuringDownload: true,
    noDuplicateDownload: true,
    cancelAndRetry: true,
    inlineModalError: true,
    successAndEnabledState: true,
    skydiveSuccessDialogAndManualSettings: true,
    dismissedInstallNotifiesOnCompletion: true,
    pageAndUnmountDismiss: true,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/agent-install-research/marketplace-dialog-ui-result.json",
    JSON.stringify(report, null, 2),
  );
  console.log("PASS", report);
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
