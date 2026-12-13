// Real PluginPages/PluginHost and sandboxed iframes. Synthetic data only.
import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/plugin-switch-20261115/browser");
await mkdir(output, { recursive: true });
const plugins = "ABCDEFG".split("").map((name, i) => ({
  id: "qa." + name,
  enabled: true,
  manifest: {
    id: "qa." + name,
    name: "切换验收 " + name,
    version: "1.0.0",
    permissions: [],
    panel: "panel.html",
  },
  panelHtml: `<style>body{padding:32px!important}h1{margin:0 0 24px}.card{padding:24px;background:var(--soft);border:1px solid var(--border);border-radius:12px}input{display:block;margin-top:16px;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text)}#boot{font:11px monospace;color:var(--muted)}</style><h1>插件 ${name}</h1><div class="card"><p>已打开的插件保留自己的页面、输入和滚动状态。</p><input aria-label="草稿" value="草稿 ${name}"><p id="boot"></p></div>`,
  script: `document.getElementById('boot').textContent=crypto.randomUUID();lumo.on('surface.changed',({visible})=>document.body.dataset.visible=String(visible));`,
}));
await writeFile(
  output + "/index.html",
  '<meta charset="utf-8"><meta name="lumo-plugin-nonce" content="c3dpdGNoLXFh"><meta name="lumo-plugin-style-nonce" content="c3dpdGNoLXFh"><link rel="stylesheet" href="test.css"><style>html,body,#root{margin:0;height:100%}nav{height:48px;display:flex;gap:12px;align-items:center;padding:0 20px}main{height:calc(100% - 48px)}</style><div id="root"></div><script src="test.js"></script>',
);
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React from 'react';import{createRoot}from'react-dom/client';import{PluginPages}from'./apps/desktop/src/components/PluginPages';import'./apps/desktop/src/styles.less';import'./apps/desktop/src/theme.less';
const plugins=${JSON.stringify(plugins)};
window.__qaState={plugins,sessions:[],roles:[],resources:[],activeSession:'',notify:()=>{},update:()=>{},save:async()=>{}};
const root=createRoot(document.getElementById('root'));window.__select=(id)=>{root.render(<><nav>{plugins.map(p=><button key={p.id} onClick={()=>window.__select(p.id)}>{p.manifest.name}</button>)}</nav><main><PluginPages plugins={plugins} activeId={id}/></main></>)};window.__select('qa.A');
`,
  },
  bundle: true,
  format: "iife",
  outfile: output + "/test.js",
  plugins: [
    {
      name: "isolated-store",
      setup(b) {
        b.onResolve({ filter: /\/lib\/store$/ }, () => ({ path: "store", namespace: "qa" }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          contents:
            "export const useHub=s=>s(window.__qaState);useHub.getState=()=>window.__qaState;useHub.subscribe=()=>()=>{};",
          loader: "js",
        }));
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const file = resolve(output, "." + new URL(req.url, "http://localhost").pathname);
    if (!file.startsWith(output + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)] ||
        "text/plain",
    );
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const results = [];
try {
  for (const engine of process.env.LUMO_SWITCH_PREVIEW_WEBKIT === "1"
    ? ["chromium", "webkit"]
    : ["chromium"]) {
    console.log("Starting", engine);
    const browser = await (engine === "webkit" ? webkit : chromium).launch({
      headless: engine === "chromium",
      timeout: 15000,
      ...(engine === "chromium" ? { channel: "chrome" } : {}),
    });
    try {
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
      const boot = async (name) =>
        page.frameLocator(`iframe[title="切换验收 ${name}"]`).locator("#boot").textContent();
      const select = async (name) => {
        await page.evaluate((id) => window.__select(id), "qa." + name);
        await page.locator(`[data-plugin-page="qa.${name}"]`).waitFor({ state: "visible" });
        await page
          .frameLocator(`iframe[title="切换验收 ${name}"]`)
          .locator("#boot")
          .filter({ hasText: /./ })
          .waitFor();
        await page
          .locator(`[data-plugin-page="qa.${name}"] .plugin-runtime-loading`)
          .waitFor({ state: "hidden" });
      };
      const boots = {};
      for (const name of "ABCDEF") {
        await select(name);
        boots[name] = await boot(name);
        await page
          .frameLocator(`iframe[title="切换验收 ${name}"]`)
          .getByRole("textbox", { name: "草稿" })
          .fill("保留编辑 " + name);
      }
      await page.evaluate(() => {
        window.__loadingFlashes = [];
        const scan = () => {
          for (const page of document.querySelectorAll("[data-plugin-page]"))
            if (
              getComputedStyle(page).display !== "none" &&
              page.querySelector(".plugin-runtime-loading")
            )
              window.__loadingFlashes.push(page.dataset.pluginPage);
        };
        window.__watch = new MutationObserver(scan);
        window.__watch.observe(document.querySelector("main"), {
          subtree: true,
          childList: true,
          attributes: true,
        });
      });
      for (let round = 0; round < 3; round++)
        for (const name of "ABCDEF") {
          await select(name);
          assert.equal(
            await boot(name),
            boots[name],
            engine + " must retain iframe context " + name,
          );
          assert.equal(
            await page
              .frameLocator(`iframe[title="切换验收 ${name}"]`)
              .getByRole("textbox", { name: "草稿" })
              .inputValue(),
            "保留编辑 " + name,
          );
        }
      assert.deepEqual(
        await page.evaluate(() => window.__loadingFlashes),
        [],
        engine + " warm pages must never show the loading screen",
      );
      await page.evaluate(() => window.__watch.disconnect());
      await select("A");
      await page.screenshot({ path: output + "/" + engine + "-warm.png" });
      await select("G");
      assert.equal(await page.locator("iframe").count(), 6, "visited cache must remain bounded");
      assert.equal(
        await page.locator('[data-plugin-page="qa.B"]').count(),
        0,
        "least recently used page is evicted",
      );
      await page.evaluate(() => window.__select(""));
      assert.equal(
        await page.locator("[data-plugin-page]:visible").count(),
        0,
        "leaving plugins hides every retained page",
      );
      assert.deepEqual(errors, []);
      results.push({
        engine,
        passed: true,
        retainedPages: 6,
        warmSwitches: 18,
        loadingFlashes: 0,
        draftsPreserved: true,
        evictionPassed: true,
      });
    } catch (error) {
      console.error(engine, error);
      throw error;
    } finally {
      await browser.close();
    }
  }
  await writeFile(output + "/result.json", JSON.stringify({ passed: true, results }, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  server.close();
}
