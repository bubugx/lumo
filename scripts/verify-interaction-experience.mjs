import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";
import { build as bundle } from "esbuild";

const baseline = process.argv.includes("--baseline");
const artifacts = resolve(
  process.env.LUMO_INTERACTION_OUTPUT || "work/qa/interaction-experience-20261213",
);
const output = await mkdtemp(join(tmpdir(), "lumo-interaction-"));
await mkdir(artifacts, { recursive: true });
const source = `
import React,{useState,useRef}from'react';import{createRoot}from'react-dom/client';
import{Button,Input,message,confirmAction,useMotion}from'@lumo/ui';import{Modal as PluginModal}from'@lumo/ui/dialog';
import{Appearance}from'./components/Appearance';import{RefreshButton}from'./components/RefreshButton';
import{Popover}from'./components/Popover';import{Modal}from'./components/Modal';import{ResizeHandle}from'./components/ResizeHandle';
import{Select}from'./components/Select';import{initializeTheme,useTheme}from'./lib/theme';
import{pluginDocument,pluginTheme}from'./lib/plugins/sandbox';
import pluginStyles from '../../../packages/ui/plugin.less?inline';
import{AgentConstruction}from'../../../plugins/figma/src/AgentConstruction';
import'./styles.less';import'./theme.less';import'@lumo/ui/style.less';
initializeTheme();window.__qa={theme:useTheme,pluginDocument,pluginTheme,pluginStyles,message,refreshes:0,resizeUpdates:0};
function ConstructionProbe(){const[targets,setTargets]=useState([]),scene=useRef(null);return <section style={{marginTop:24}}><Button onClick={()=>setTargets([{id:'qa-node',matrix:[1,0,0,1,20,10],width:120,height:60,reveal:true}])}>模拟设计更新</Button><div style={{position:'relative',width:400,maxWidth:'100%',height:100}}><style>{'.agent-construction{position:absolute;inset:0;pointer-events:none}.agent-outline,.agent-flight{opacity:0}'}</style><svg ref={scene}><rect data-node-id='qa-node' x='20' y='10' width='120' height='60' fill='var(--soft)'/></svg><AgentConstruction targets={targets} scene={scene} pan={{x:0,y:0}} zoom={1}/></div></section>}
function App(){const[modal,setModal]=useState(''),[width,setWidth]=useState(260),[value,setValue]=useState('first');
const[pending,setPending]=useState(false);window.__qa.setPending=setPending;
const motion=useMotion();window.__qa.motion=motion;
return <main style={{maxWidth:800,margin:'32px auto',padding:24}}><Appearance/>
<section style={{display:'flex',gap:12,marginTop:32}}>
<RefreshButton title='即时刷新' onRefresh={()=>{window.__qa.refreshes++}}/>
<RefreshButton title='等待刷新' onRefresh={()=>{window.__qa.pendingCalls=(window.__qa.pendingCalls||0)+1;return new Promise(resolve=>{window.__qa.resolveRefresh=resolve})}}/>
<Button onClick={()=>message('检查完成','success')}>显示通知</Button>
<Button onClick={()=>message('连接失败','error',{details:'请检查本地连接并重试'})}>显示错误</Button>
<Button onClick={()=>{window.__qa.confirmed=null;confirmAction('是否继续？').then(value=>window.__qa.confirmed=value)}}>操作确认</Button>
<Button onClick={()=>setModal('client')}>客户端弹窗</Button><Button onClick={()=>setModal('plugin')}>插件弹窗</Button>
</section><section style={{display:'flex',gap:12,marginTop:24}}>
<Popover label='操作菜单' side='bottom' trigger={<Button>打开菜单</Button>}><Button>菜单操作</Button></Popover>
<Select label='验收选择器' value={value} options={[{value:'first',label:'第一个选项'},{value:'second',label:'第二个选项'}]} onValueChange={setValue}/>
</section><section style={{display:'flex',gap:12,marginTop:16}}>
<Button className='primary danger' loading={pending}>删除记录</Button>
<Button className='primary' loading={pending}>保存设置</Button>
<Button className='secondary' loading={pending}>读取记录</Button>
<Button className='primary danger' disabled>不可删除</Button>
</section><div style={{display:'flex',height:100,position:'relative',marginTop:24}}><aside style={{width,background:'var(--soft)'}}>工作区面板</aside>
<ResizeHandle label='调整面板宽度' value={width} min={180} max={420} onChange={next=>{window.__qa.resizeUpdates++;setWidth(next)}}/>
<iframe title='文件查看器滚动验收' sandbox='allow-scripts' style={{flex:1,minWidth:0,border:0}} srcDoc={'<main style="height:2000px">HTML 文件预览</main><script>window.previewInstance = Math.random()</script>'}/><output>{width}</output></div>
{modal==='client'&&<Modal title='客户端任务' onClose={()=>setModal('')}><Input aria-label='客户端名称'/><div className='modal-actions'><Button onClick={()=>setModal('')}>完成</Button></div></Modal>}
{modal==='plugin'&&<PluginModal title='插件任务' onClose={()=>setModal('')}><style>{pluginStyles}</style><Input aria-label='插件名称'/><footer><Button onClick={()=>setModal('')}>完成</Button></footer></PluginModal>}
<div id='plugin-area'/><ConstructionProbe/></main>};createRoot(document.getElementById('root')).render(<App/>);`;

await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  logLevel: "error",
  build: { outDir: output, emptyOutDir: true },
  plugins: [
    {
      name: "interaction-acceptance",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://localhost").pathname;
    const file = resolve(output, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(output + "/")) throw Error("Invalid path");
    response.setHeader(
      "content-type",
      { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" }[
        extname(file)
      ] || "application/octet-stream",
    );
    response.end(await readFile(file));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(10000);
const result = { baseline, refreshMs: [], checks: [] };
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  await page.getByRole("button", { name: "即时刷新", exact: true }).waitFor();
  for (let i = 0; i < 5; i++) {
    result.refreshMs.push(
      await page.getByRole("button", { name: "即时刷新", exact: true }).evaluate(
        (element) =>
          new Promise((resolve) => {
            const start = performance.now();
            const check = () => {
              if (
                performance.now() - start > 2000 ||
                document.querySelector('[aria-label="即时刷新"]')?.getAttribute("aria-busy") ===
                  "false"
              )
                resolve(performance.now() - start);
              else requestAnimationFrame(check);
            };
            requestAnimationFrame(check);
            element.click();
          }),
      ),
    );
  }
  assert.equal(await page.evaluate(() => window.__qa.refreshes), 5);
  if (!baseline) {
    assert(
      Math.max(...result.refreshMs) < 200,
      "Fast refresh must not have a synthetic minimum wait",
    );
    result.checks.push("Refresh follows the real promise, without a minimum delay");
    const pending = page.getByRole("button", { name: "等待刷新", exact: true });
    await pending.focus();
    const initialBox = await pending.boundingBox();
    await pending.click();
    await page.waitForFunction(() => window.__qa.resolveRefresh);
    await page.waitForTimeout(200);
    assert.equal(await pending.getAttribute("aria-busy"), "true");
    assert(await pending.evaluate((element) => element === document.activeElement));
    await pending.evaluate((element) => {
      element.click();
      element.click();
    });
    assert.equal(await page.evaluate(() => window.__qa.pendingCalls), 1);
    assert.deepEqual(await pending.boundingBox(), initialBox);
    await page.evaluate(() => window.__qa.resolveRefresh());
    await page.waitForFunction(
      () => document.querySelector('[aria-label="等待刷新"]').getAttribute("aria-busy") === "false",
    );
    assert(await pending.evaluate((element) => element === document.activeElement));
    result.checks.push(
      "Pending refresh preserves size and focus, rejects duplicate submissions, and restores immediately on completion",
    );

    const buttonPalette = (button) =>
      button.evaluate((element) => {
        const { backgroundColor, color, opacity } = getComputedStyle(element);
        return { backgroundColor, color, opacity };
      });
    const actions = ["删除记录", "保存设置", "读取记录"].map((name) =>
      page.getByRole("button", { name, exact: true }),
    );
    for (const theme of [
      { mode: "light" },
      { mode: "dark" },
      { mode: "custom", base: "light", accent: "#7769b2" },
    ]) {
      await page.evaluate((value) => window.__qa.theme.getState().set(value), theme);
      const ready = await Promise.all(actions.map(buttonPalette));
      assert.deepEqual(ready[0], {
        backgroundColor: "rgb(180, 35, 24)",
        color: "rgb(255, 255, 255)",
        opacity: "1",
      });
      await page.evaluate(() => window.__qa.setPending(true));
      for (const [index, button] of actions.entries()) {
        await button.locator(".lumo-button-spinner").waitFor();
        assert.equal(await button.getAttribute("aria-busy"), "true");
        assert.equal(await button.isDisabled(), true);
        await button.hover();
        assert.deepEqual(await buttonPalette(button), ready[index]);
      }
      await page.mouse.move(1, 1);
      await page.evaluate(() => window.__qa.setPending(false));
      await actions[0].locator(".lumo-button-spinner").waitFor({ state: "detached" });
      const disabled = page.getByRole("button", { name: "不可删除", exact: true });
      assert.equal((await buttonPalette(disabled)).opacity, "0.65");
      assert.notEqual((await buttonPalette(disabled)).backgroundColor, ready[0].backgroundColor);
    }
    await page.evaluate(() => window.__qa.theme.getState().set({ mode: "light" }));
    result.checks.push(
      "Pending actions preserve their button palette in light, dark and custom themes",
    );

    const trigger = page.getByRole("button", { name: "打开菜单", exact: true });
    await trigger.click();
    const menu = page.getByRole("dialog", { name: "操作菜单" });
    await menu.waitFor();
    assert.equal(
      await menu.evaluate((element) => getComputedStyle(element).animationName),
      "lumo-surface-enter",
    );
    assert.deepEqual(
      await menu.evaluate((element) =>
        getComputedStyle(element).transformOrigin.split(" ").map(parseFloat),
      ),
      await menu.evaluate((element) =>
        getComputedStyle(element)
          .getPropertyValue("--radix-popover-content-transform-origin")
          .split(" ")
          .map(parseFloat),
      ),
    );
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert(await trigger.evaluate((element) => element === document.activeElement));
    for (const [button, name, field] of [
      ["客户端弹窗", "客户端任务", "客户端名称"],
      ["插件弹窗", "插件任务", "插件名称"],
    ]) {
      await page.getByRole("button", { name: button, exact: true }).click();
      const dialog = page.getByRole("dialog", { name, exact: true });
      await dialog.waitFor();
      await page.getByRole("textbox", { name: field }).fill("交互验收");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction((label) => document.activeElement?.textContent === label, button);
      assert(
        await page
          .getByRole("button", { name: button, exact: true })
          .evaluate((element) => element === document.activeElement),
        button +
          " focus restore: " +
          (await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 300))),
      );
    }
    await page.getByRole("combobox", { name: "验收选择器", exact: true }).click();
    await page.getByRole("option", { name: "第二个选项", exact: true }).click();
    assert(
      (await page.getByRole("combobox", { name: "验收选择器", exact: true }).innerText()).includes(
        "第二个选项",
      ),
    );
    result.checks.push(
      "Client and plugin dialogs, trigger origin, select keyboard/focus and Escape restoration work with production components",
    );

    await page.mouse.move(5, 5);
    await page.evaluate(() => window.__qa.message("可阅读通知", "info", { duration: 300 }));
    const notification = page.locator(".lumo-message").filter({ hasText: "可阅读通知" });
    await notification.hover();
    await page.waitForTimeout(420);
    assert.equal(await notification.count(), 1);
    await notification.getByRole("button", { name: "关闭提示" }).focus();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(420);
    assert.equal(await notification.count(), 1);
    await trigger.focus();
    await notification.waitFor({ state: "detached" });
    await page.evaluate(() =>
      window.__qa.message("详细诊断", "error", { duration: 300, details: "保留诊断以供复制" }),
    );
    const diagnostic = page.locator(".lumo-message").filter({ hasText: "详细诊断" });
    await diagnostic.locator("summary").click();
    await trigger.focus();
    await page.mouse.move(5, 5);
    await page.waitForTimeout(420);
    assert.equal(await diagnostic.count(), 1);
    await diagnostic.getByRole("button", { name: "关闭提示" }).click();
    await page.evaluate(() => {
      window.__qa.oldDismiss = window.__qa.message("可替换通知", "info", { duration: 300 });
      window.__qa.message("可替换通知", "success", { duration: 0 });
      window.__qa.oldDismiss();
      for (let i = 0; i < 6; i++) window.__qa.message("通知 " + i, "info", { duration: 0 });
    });
    await page.waitForTimeout(350);
    assert.equal(await page.locator(".lumo-message").count(), 4);
    assert.equal(
      await page
        .locator(".lumo-message")
        .last()
        .innerText()
        .then((value) => value.includes("通知 5")),
      true,
    );
    await page
      .locator(".lumo-message-close")
      .evaluateAll((elements) => elements.forEach((element) => element.click()));
    await page.getByRole("button", { name: "操作确认", exact: true }).click();
    assert.equal(
      await page
        .getByRole("button", { name: "取消", exact: true })
        .evaluate((element) => element === document.activeElement),
      true,
    );
    await page.evaluate(() => window.__qa.message("弹窗内通知", "info", { duration: 0 }));
    assert.equal(await page.locator("dialog[open] > .lumo-messages .lumo-message").count(), 1);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => window.__qa.confirmed), false);
    result.checks.push(
      "Notifications pause for hover, keyboard focus and expanded diagnostics; replacement, eviction and modal layering remain correct",
    );

    const separator = page.getByRole("separator", { name: "调整面板宽度" });
    const dividerBox = await separator.boundingBox();
    const startX = dividerBox.x + dividerBox.width / 2;
    await page.mouse.move(startX, dividerBox.y + dividerBox.height / 2);
    await page.mouse.down();
    const batching = await separator.evaluate((element, x) => {
      window.__qa.resizeUpdates = 0;
      for (let i = 1; i <= 80; i++)
        window.dispatchEvent(
          new PointerEvent("pointermove", { button: 0, buttons: 1, pointerId: 1, clientX: x + i }),
        );
      const during = window.__qa.resizeUpdates;
      window.dispatchEvent(
        new PointerEvent("pointerup", { button: 0, pointerId: 1, clientX: x + 80 }),
      );
      return { during, total: window.__qa.resizeUpdates };
    }, startX);
    await page.mouse.up();
    assert.deepEqual(batching, { during: 0, total: 1 });
    await page.waitForFunction(
      () => document.querySelector('[role="separator"]').getAttribute("aria-valuenow") === "340",
    );
    await separator.focus();
    await page.keyboard.press("Home");
    assert.equal(await separator.getAttribute("aria-valuenow"), "180");
    await page.keyboard.press("End");
    assert.equal(await separator.getAttribute("aria-valuenow"), "420");
    result.resizeBatching = batching;
    result.checks.push(
      "80 pointer moves coalesce into one final resize; final position and Home/End keyboard alternatives are preserved",
    );

    const preview = page.locator('iframe[title="文件查看器滚动验收"]');
    const previewFrame = await (await preview.elementHandle()).contentFrame();
    await previewFrame.waitForFunction(() => window.previewInstance !== undefined);
    const previewInstance = await previewFrame.evaluate(() => window.previewInstance);
    const scrollTop = () => previewFrame.evaluate(() => window.scrollY);
    for (const missedRelease of [false, true]) {
      if (missedRelease) {
        await page.evaluate(() => {
          const release = new AbortController();
          window.__qa.release = release;
          for (const event of ["pointerup", "lostpointercapture"])
            window.addEventListener(event, (event) => event.stopImmediatePropagation(), {
              capture: true,
              signal: release.signal,
            });
        });
      }
      const before = await scrollTop();
      const divider = await separator.boundingBox();
      const x = divider.x + divider.width / 2;
      const y = divider.y + divider.height / 2;
      const width = Number(await separator.getAttribute("aria-valuenow"));
      const delta = width > 350 ? -50 : 50;
      await page.mouse.move(x, y);
      await page.mouse.down();
      // Finish over the preview, including when the divider has moved.
      await page.mouse.move(x + (delta < 0 ? -50 : 50), y);
      await page.waitForFunction(
        (width) =>
          document.querySelector('[role="separator"]').getAttribute("aria-valuenow") === width,
        String(width + delta),
      );
      const frameBox = await preview.boundingBox();
      await page.mouse.move(frameBox.x + frameBox.width / 2, y);
      await page.mouse.up();
      await page.evaluate(() => window.__qa.release?.abort());
      if (missedRelease) await page.mouse.wheel(0, 160);
      await page.locator(".resize-shield").waitFor({ state: "detached", timeout: 2500 });
      assert.equal(await page.locator("body.resizing").count(), 0);
      assert.equal(await scrollTop(), before, "resizing should preserve the reading position");
      await preview.hover();
      await page.mouse.wheel(0, 160);
      await previewFrame.waitForFunction((top) => window.scrollY > top, before);
      assert.equal(await previewFrame.evaluate(() => window.previewInstance), previewInstance);
    }
    const lowerPosition = await scrollTop();
    await page.mouse.wheel(0, -160);
    await previewFrame.waitForFunction((top) => window.scrollY < top, lowerPosition);
    result.checks.push(
      "HTML preview scrolls after resizing and recovers from missing release events without reloading",
    );

    assert.equal(await page.getByRole("combobox", { name: "动态效果", exact: true }).count(), 0);
    await page.evaluate(() =>
      localStorage.setItem(
        "lumo.appearance",
        JSON.stringify({ ...window.__qa.theme.getState().settings, motion: "reduce" }),
      ),
    );
    await page.reload();
    await page.waitForFunction(() => window.__qa.motion === true);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.motion), undefined);

    const probe = await bundle({
      stdin: {
        contents: `import{canAnimate,subscribeMotion}from'@lumo/ui/motion';const update=()=>document.querySelector('#policy').textContent=String(canAnimate());subscribeMotion(update);update();window.lumo.on('surface.changed',()=>{});`,
        resolveDir: resolve("apps/desktop"),
        loader: "js",
      },
      bundle: true,
      write: false,
      format: "iife",
    });
    await page.evaluate(
      ({ script }) => {
        const frame = document.createElement("iframe");
        frame.title = "插件交互验收";
        frame.setAttribute("sandbox", "allow-scripts");
        frame.style.cssText =
          "width:100%;height:140px;border:1px solid var(--border);margin-top:24px";
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {};
        window.__qa.port = channel.port1;
        const connect = (event) => {
          if (event.source !== frame.contentWindow || event.data?.event !== "runtime.bootstrap")
            return;
          frame.contentWindow.postMessage({ event: "runtime.connect" }, "*", [channel.port2]);
          window.removeEventListener("message", connect);
        };
        window.addEventListener("message", connect);
        frame.srcdoc = window.__qa.pluginDocument(
          {
            panelHtml:
              "<style>" +
              window.__qa.pluginStyles +
              '</style><div data-lumo-ready>插件动效策略：<output id="policy"></output></div><button class="lumo-button" aria-busy="true"><svg class="lumo-button-spinner" width="14" height="14"><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor"/></svg>正在读取</button>',
            script,
          },
          "qa-token",
          false,
          document,
          true,
        );
        document.querySelector("#plugin-area").append(frame);
        window.addEventListener("lumo:theme-change", () =>
          channel.port1.postMessage(window.__qa.pluginTheme(document)),
        );
      },
      { script: probe.outputFiles[0].text },
    );
    const plugin = page.frameLocator('iframe[title="插件交互验收"]');
    await plugin.locator("#policy").filter({ hasText: "true" }).waitFor();
    await page.evaluate(() =>
      window.__qa.port.postMessage({ event: "surface.changed", detail: { visible: false } }),
    );
    await plugin.locator("#policy").filter({ hasText: "false" }).waitFor();
    assert.equal(
      await plugin
        .locator(".lumo-button-spinner")
        .evaluate((element) => getComputedStyle(element).animationPlayState),
      "paused",
    );
    await page.evaluate(() =>
      window.__qa.port.postMessage({ event: "surface.changed", detail: { visible: true } }),
    );
    await plugin.locator("#policy").filter({ hasText: "true" }).waitFor();
    await page.evaluate(() => window.__qa.theme.getState().set({ mode: "dark" }));
    await plugin.locator('html.dark[data-theme="dark"]').waitFor();
    assert(
      await page.evaluate(() =>
        new DOMParser()
          .parseFromString(
            window.__qa.pluginDocument(
              { panelHtml: "<div/>", script: "" },
              "initial-theme",
              false,
              document,
              true,
            ),
            "text/html",
          )
          .documentElement.classList.contains("dark"),
      ),
    );
    await page.evaluate(() => window.__qa.theme.getState().set({ mode: "light" }));
    await plugin.locator('html:not(.dark)[data-theme="light"]').waitFor();
    assert.notEqual(
      await plugin
        .locator(".lumo-button-spinner")
        .evaluate((element) => getComputedStyle(element).animationName),
      "none",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => window.__qa.motion === false);
    await plugin.locator('html[data-motion="reduce"]').waitFor();
    await plugin.locator("#policy").filter({ hasText: "false" }).waitFor();
    assert.equal(
      await plugin
        .locator(".lumo-button-spinner")
        .evaluate((element) => getComputedStyle(element).animationName),
      "none",
    );
    await trigger.click();
    assert.equal(await menu.evaluate((element) => getComputedStyle(element).animationName), "none");
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => window.__qa.motion === true);
    await plugin.locator('html[data-motion="system"]').waitFor();
    await plugin.locator("#policy").filter({ hasText: "true" }).waitFor();
    assert.notEqual(
      await plugin
        .locator(".lumo-button-spinner")
        .evaluate((element) => getComputedStyle(element).animationName),
      "none",
    );
    result.checks.push(
      "Motion setting is absent, legacy app reduction is ignored, and real opaque plugins receive OS motion policy and visibility consistently",
    );

    await page.getByRole("button", { name: "模拟设计更新", exact: true }).click();
    assert(
      await page
        .locator(".agent-outline")
        .evaluate((element) => element.getAnimations().length > 0),
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.agent-outline,[data-node-id="qa-node"]')].every(
        (element) => element.getAnimations().length === 0,
      ),
    );
    await page.emulateMedia({ reducedMotion: "no-preference" });
    result.checks.push(
      "The real Design construction component cancels active Web Animations when the host reduces motion, without replaying an old update",
    );

    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => window.__qa.theme.getState().set({ mode: value }), theme);
      await page.getByRole("button", { name: "客户端弹窗", exact: true }).click();
      await page.waitForTimeout(220);
      await page.screenshot({ path: join(artifacts, "client-dialog-" + theme + ".png") });
      await page.keyboard.press("Escape");
      await page
        .getByRole("dialog", { name: "客户端任务", exact: true })
        .waitFor({ state: "detached" });
    }
    await page.setViewportSize({ width: 800, height: 900 });
    await page.screenshot({ path: join(artifacts, "client-narrow.png") });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    result.checks.push("Light, dark and narrow layouts captured without page overflow");
  }
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, baseline ? "baseline.json" : "results.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
