import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { chromium } from "playwright";
const panel = await readFile("plugins/agentplay/panel.html", "utf8"),
  script = await readFile("plugins/agentplay/index.js", "utf8");
const created = Date.parse("2026-11-02T12:00:00Z");
const catalog = {
  sessions: [
    {
      id: "qa-session",
      title: "Lumo 项目验收",
      records: [
        {
          kind: "start",
          at: created,
          runId: "qa-run",
          sessionId: "qa-session",
          agentId: "codex",
          cwd: "/qa/project",
        },
        {
          kind: "tool",
          at: created + 1000,
          runId: "qa-run",
          sessionId: "qa-session",
          tool: "Read",
          id: "t1",
          file_path: "/qa/project/src/index.js",
        },
        {
          kind: "done",
          at: created + 2000,
          runId: "qa-run",
          sessionId: "qa-session",
          status: "completed",
        },
      ],
    },
  ],
};
const markup = (locale) =>
  `<!doctype html><html><body style="margin:0;height:100vh"><iframe title="执行分析" style="width:100%;height:100%;border:0" sandbox="allow-scripts allow-forms allow-downloads"></iframe><script>const storage=new Map();addEventListener('message',async e=>{if(!e.data?.rpc)return;const{id,method,args}=e.data;let result,error;try{if(method==='execution.catalog')result=${JSON.stringify(catalog)};else if(method==='execution.projects'||method==='execution.journals'||method==='execution.history.roots')result=[];else if(method==='storage.get')result=storage.get(args.key)||null;else if(method==='storage.set')storage.set(args.key,args.value);else throw Error(method);}catch(x){error=x.message;}e.source.postMessage({id,result,error},'*');});document.querySelector('iframe').srcdoc=${JSON.stringify(`<!doctype html><html lang="${locale}" data-lumo-plugin><meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'nonce-test';style-src 'unsafe-inline';font-src data:;img-src data: blob:;connect-src 'none';worker-src blob:;base-uri 'none'">${panel}<script nonce="test">window.__drawnLabels=[];const originalFillText=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(text,...args){window.__drawnLabels.push(text);if(window.__drawnLabels.length>50)window.__drawnLabels.shift();return originalFillText.call(this,text,...args);};let seq=0;const pending=new Map();window.lumo={invoke:(method,args={})=>new Promise((resolve,reject)=>{let id=++seq;pending.set(id,{resolve,reject});parent.postMessage({rpc:true,id,method,args},'*');})};addEventListener('message',e=>{const p=pending.get(e.data?.id);if(p){pending.delete(e.data.id);e.data.error?p.reject(Error(e.data.error)):p.resolve(e.data.result);}});${script.replace(/<\/script/gi, "<\\/script")}</script>`).replace(/<\/script/gi, "<\\/script")};</script></body></html>`;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(markup(req.url === "/?lang=en" ? "en" : "zh-CN"));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
await mkdir("work/deploy/screenshots", { recursive: true });
const results = [];
try {
  for (const [name, engine] of [["chromium", chromium]]) {
    const browser = await engine.launch({
      headless: true,
      ...(name === "chromium" ? { channel: "chrome" } : {}),
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 840 },
      });
      const errors = [];
      page.on("pageerror", (e) => {
        errors.push(e.message);
        console.log("PAGEERROR", e.message);
      });
      page.on("console", (m) => {
        if (m.type() === "error") console.log("CONSOLE", m.text());
      });
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      const frame = page.frames().find((f) => f.parentFrame());
      const external = [];
      page.on("request", (r) => {
        if (
          !r.url().startsWith("http://127.0.0.1:") &&
          !r.url().startsWith("blob:") &&
          !r.url().startsWith("data:")
        )
          external.push(r.url());
      });
      await page.waitForTimeout(500);
      await frame.getByText("Lumo 项目验收", { exact: true }).first().waitFor({ timeout: 10000 });
      const header = await frame
        .locator("header")
        .first()
        .evaluate((element) => {
          const logo = element.querySelector("img").getBoundingClientRect();
          return {
            display: getComputedStyle(element).display,
            width: logo.width,
            height: logo.height,
          };
        });
      assert.deepEqual(header, { display: "flex", width: 28, height: 28 });
      await frame.getByText("Lumo 项目验收", { exact: true }).first().click();
      await page.waitForTimeout(500);
      assert.equal(errors.length, 0, errors.join("\n"));
      const state = await frame.evaluate(() => ({
        hash: location.hash,
        text: document.body.innerText,
      }));
      assert.ok(state.text.includes("src/index.js") || state.text.includes("index.js"), state.text);
      assert.ok(state.text.includes("Lumo"));
      await page.screenshot({
        path: `work/deploy/screenshots/agentplay-js-${name}.png`,
      });
      await frame.getByRole("combobox", { name: "路径隐私" }).click();
      await frame.getByRole("option", { name: "哈希路径", exact: true }).click();
      await page.waitForTimeout(300);
      assert.equal(errors.length, 0, errors.join("\n"));
      const docs = await frame.evaluate(async () => ({
        json: await (await fetch("/api/lumo/export?id=lumo:qa-session")).json(),
        gzip: Array.from(
          new Uint8Array(
            await (await fetch("/api/lumo/export?id=lumo:qa-session&format=gzip")).arrayBuffer(),
          ),
        ),
      }));
      const { gunzipSync } = await import("node:zlib");
      assert.equal(JSON.parse(gunzipSync(Buffer.from(docs.gzip))).session.id, "lumo:qa-session");
      assert.equal(docs.json.session.title, "Lumo 项目验收");
      assert.equal(docs.json.totals.tokens, null);
      await page.evaluate(() =>
        document.querySelector("iframe").contentWindow.postMessage({ scheme: "dark" }, "*"),
      );
      await frame.waitForFunction(() => document.documentElement.classList.contains("dark"));
      await page.screenshot({
        path: "work/deploy/screenshots/agentplay-js-dark.png",
      });
      const downloadPromise = page.waitForEvent("download");
      await frame.getByRole("button", { name: "导出 JSON", exact: true }).click();
      const download = await downloadPromise;
      const downloadPath = "work/agentplay-js-export.json";
      await download.saveAs(downloadPath);
      assert.equal(JSON.parse(await readFile(downloadPath, "utf8")).session.id, "lumo:qa-session");
      await frame.getByText("统计洞察", { exact: true }).first().click();
      await frame.getByText("运行健康度", { exact: true }).first().waitFor();
      await frame.getByText("运行健康度", { exact: true }).first().click();
      await frame.getByText("/ 100", { exact: true }).waitFor();
      await frame.getByText("自动调优", { exact: true }).first().click();
      await frame.getByText("运行计划", { exact: true }).waitFor();
      await frame.getByRole("combobox", { name: "会话来源" }).click();
      await frame.getByRole("option", { name: "工具自身历史", exact: true }).click();
      await page.waitForTimeout(300);
      await frame.getByRole("combobox", { name: "会话来源" }).click();
      await frame.getByRole("option", { name: "Lumo 会话", exact: true }).click();
      const chooserPromise = page.waitForEvent("filechooser");
      await frame.getByRole("button", { name: "打开地图文件", exact: true }).click();
      await (await chooserPromise).setFiles(downloadPath);
      await frame.getByText("会话", { exact: true }).first().click();
      await frame.getByRole("button", { name: "播放速度", exact: true }).waitFor();
      assert.equal(errors.length, 0, errors.join("\n"));
      await page.setViewportSize({ width: 960, height: 760 });
      await page.goto(`http://127.0.0.1:${server.address().port}/?lang=en`);
      const englishFrame = page.frames().find((f) => f.parentFrame());
      await englishFrame.getByText("Lumo 项目验收", { exact: true }).first().click();
      await englishFrame.getByRole("button", { name: "Export JSON", exact: true }).waitFor();
      await englishFrame.waitForFunction(() => window.__drawnLabels.includes("Events"));
      const selectedHash = await englishFrame.evaluate(() => {
        window.__originalTimeline = document.querySelector("canvas");
        return location.hash;
      });
      assert.equal(await englishFrame.title(), "AgentPlay · Execution Analytics");
      assert.equal(
        await englishFrame.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      const switchLanguage = (locale) =>
        englishFrame.evaluate((next) => {
          window.__drawnLabels.length = 0;
          document.documentElement.lang = next;
          window.dispatchEvent(new Event("lumo:language-change"));
        }, locale);
      await switchLanguage("zh-CN");
      await englishFrame.getByRole("button", { name: "导出 JSON", exact: true }).waitFor();
      await englishFrame.waitForFunction(() => window.__drawnLabels.includes("事件"));
      await switchLanguage("en");
      await englishFrame.getByRole("button", { name: "Export JSON", exact: true }).waitFor();
      await englishFrame.waitForFunction(() => window.__drawnLabels.includes("Events"));
      assert.equal(
        await englishFrame.evaluate(
          () => document.querySelector("canvas") === window.__originalTimeline,
        ),
        true,
      );
      assert.equal(await englishFrame.evaluate(() => location.hash), selectedHash);
      assert.equal(errors.length, 0, errors.join("\n"));
      await page.screenshot({ path: "work/deploy/screenshots/agentplay-js-english.png" });
      assert.deepEqual(external, []);
      results.push({
        engine: name,
        sessionNavigation: true,
        privacySwitch: true,
        exportAndImport: true,
        themeBridge: true,
        liveLanguageAndCanvas: true,
        insightsHealthAutotune: true,
        externalRequests: external,
        errors,
      });
    } finally {
      await browser.close();
    }
  }
  console.log(JSON.stringify(results, null, 2));
  await writeFile("work/agentplay-js-browser.json", JSON.stringify(results, null, 2));
} finally {
  server.close();
}
