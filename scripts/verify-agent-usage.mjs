import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const output = resolve("work/deploy/usage-ui");
await mkdir(output, { recursive: true });
await mkdir("work/deploy/screenshots", { recursive: true });
await mkdir("work/agent-install-research", { recursive: true });
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React from 'react';import{createRoot}from'react-dom/client';import{UsageViewer}from'./apps/desktop/src/components/UsageViewer';import{useHub,handleEvent}from'./apps/desktop/src/lib/store';import{recordUsage}from'./apps/desktop/src/lib/agent-usage';import './apps/desktop/src/theme.less';import './apps/desktop/src/styles.less';
let records=recordUsage({},'codex','',{scope:'thread',scopeId:'t',source:'codex',inputTokens:1200,outputTokens:300,totalTokens:1500,cachedInputTokens:900,reasoningOutputTokens:100});records=recordUsage(records,'claude','',{scope:'run',scopeId:'r',source:'claude',inputTokens:500,outputTokens:100,totalTokens:600,costUsd:0.02});records=recordUsage(records,'cursor','',{scope:'context',scopeId:'a',source:'acp',contextUsed:5000,contextWindow:20000});
useHub.setState({usageRecords:records,agentQuotas:{codex:{source:'codex',updatedAt:1,limits:[{id:'missing',primary:null,secondary:null}]}},save:async()=>{},detections:[{id:'codex',installed:true}],sessions:[{id:'s',agentId:'codex',profileId:'',messages:[{id:'m',agentId:'codex',role:'assistant',status:'completed',blocks:[],runId:'late-usage'}]}]});window.__usage={hub:useHub,event:handleEvent};
createRoot(document.getElementById('root')).render(<UsageViewer/>);`,
  },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  outfile: resolve(output, "app.js"),
  plugins: [
    {
      name: "native-boundary",
      setup(b) {
        b.onResolve({ filter: /(^|\/)bridge$/ }, () => ({ path: "bridge", namespace: "qa" }));
        b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({
          loader: "js",
          contents: `
export const desktop=true;export const uid=()=>crypto.randomUUID();export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;export const errorText=e=>e.message||String(e);window.__quotaCalls=0;
export async function call(c,a){if(c==='agent_quota'){window.__quotaCalls++;if(window.__quotaMode==='error')throw Error('额度服务暂不可用');if(window.__quotaMode==='unavailable')return{source:'codex',reason:'此账号不提供订阅额度窗口',limits:[{id:'missing',primary:null,secondary:null}]};return{source:'codex',ordinaryUsageAllowed:false,limits:[{id:'codex',primary:{usedPercent:92,windowDurationMins:300,resetsAt:2000000000},secondary:{usedPercent:25,windowDurationMins:10080,resetsAt:2000000000}}]};}return null;}`,
        }));
      },
    },
  ],
});
await writeFile(
  resolve(output, "index.html"),
  '<html><head><link rel="stylesheet" href="/app.css"></head><body style="padding:30px"><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
);
const server = createServer(async (req, res) => {
  try {
    const file = resolve(output, "." + (req.url === "/" ? "/index.html" : req.url));
    if (!file.startsWith(output + "/")) throw Error("invalid path");
    res.setHeader(
      "Content-Type",
      { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[extname(file)],
    );
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "用量统计", exact: true }).click();
  const modal = page.getByRole("dialog", { name: "用量统计", exact: true });
  await modal.waitFor();
  const codex = page.getByRole("article", { name: "Codex · 默认账号 用量", exact: true });
  const claude = page.getByRole("article", { name: "Claude Code · 默认账号 用量", exact: true });
  for (const value of ["1,500", "1,200", "300"])
    await codex.getByText(value, { exact: true }).waitFor();
  await claude.getByText("600", { exact: true }).waitFor();
  await codex.getByText("缓存读取占比 75%", { exact: true }).waitFor();
  await codex.getByText("读取 900 / 输入 1,200 Token", { exact: true }).waitFor();
  assert.equal(await claude.locator(".usage-cache").count(), 0);
  await claude.getByText("已报告费用：$0.0200", { exact: true }).waitFor();
  assert.equal(
    await modal.locator(".usage-agent-card").count(),
    2,
    "context occupancy alone must not create a billed usage card",
  );
  assert.equal(
    await modal.locator(".usage-quota-list").count(),
    0,
    "cached empty buckets must not create an empty quota section",
  );
  assert.equal(
    await page.evaluate(() => window.__quotaCalls),
    0,
    "opening must not probe upstream",
  );
  await page.evaluate(() =>
    window.__usage.event({
      sessionId: "s",
      runId: "late-usage",
      kind: "usage",
      data: {
        scope: "thread",
        scopeId: "t",
        source: "codex",
        inputTokens: 1400,
        outputTokens: 300,
        totalTokens: 1700,
      },
    }),
  );
  await codex.getByText("1,700", { exact: true }).waitFor();
  await codex.getByText("缓存读取占比 75%", { exact: true }).waitFor();
  await codex
    .getByText("读取 900 / 输入 1,200 Token（仅含已报告缓存的输入）", { exact: true })
    .waitFor();
  await page.evaluate(() => window.__usage.hub.getState().update({ sessions: [] }));
  await codex.getByText("1,700", { exact: true }).waitFor();
  await page.evaluate(() => {
    const hub = window.__usage.hub;
    const records = hub.getState().usageRecords;
    const sample = Object.values(records).find((record) => record.agentId === "codex");
    hub.setState({
      profiles: [{ id: "custom", name: "自定义配置" }],
      usageRecords: {
        ...records,
        custom: {
          ...sample,
          profileId: "custom",
          scopeId: "second",
          inputTokens: 800,
          totalTokens: 1100,
          cacheReportedInputTokens: 800,
          cachedInputTokens: 100,
        },
      },
    });
  });
  await codex.getByText("缓存读取占比 50%", { exact: true }).waitFor();
  await codex.getByText("按模型配置查看", { exact: true }).click();
  await codex.getByText("CLI 默认配置", { exact: true }).waitFor();
  await codex.getByText("75% · 900 / 1,200 Token（部分输入）", { exact: true }).waitFor();
  await codex.getByText("自定义配置", { exact: true }).waitFor();
  await codex.getByText("12.5% · 100 / 800 Token", { exact: true }).waitFor();
  const query = codex.getByRole("button", { name: "查询 Codex · 默认账号 订阅额度", exact: true });
  await query.click();
  await codex.getByText("可用 8%", { exact: true }).waitFor();
  await codex.getByText("可用 75%", { exact: true }).waitFor();
  assert.equal(
    await codex
      .getByRole("progressbar", { name: "主要额度已用比例" })
      .getAttribute("aria-valuenow"),
    "92",
  );
  await page.evaluate(() => (window.__quotaMode = "error"));
  await query.click();
  await page.getByRole("alert").getByText("额度服务暂不可用", { exact: true }).waitFor();
  await codex.getByText("可用 8%", { exact: true }).waitFor();
  for (const [width, height, theme] of [
    [1280, 900, "light"],
    [1280, 900, "dark"],
    [393, 852, "light"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    assert.equal(await page.getByRole("dialog").count(), 1);
    const rect = await modal.boundingBox();
    assert(
      rect.x >= 0 &&
        rect.x + rect.width <= width &&
        rect.y >= 0 &&
        rect.y + rect.height <= height + 1,
    );
    assert(
      await modal.evaluate((el) => el.scrollWidth <= el.clientWidth),
      "modal overflows horizontally",
    );
    await page.screenshot({ path: `work/deploy/screenshots/usage-${width}-${theme}.png` });
  }
  await page.evaluate(() => (window.__quotaMode = "unavailable"));
  await query.click();
  await page.getByRole("alert").getByText("此账号不提供订阅额度窗口", { exact: true }).waitFor();
  assert.equal(
    await codex.locator(".usage-quota-list").count(),
    0,
    "unavailable response must clear previously displayed windows",
  );
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "用量统计", exact: true }).click();
  await modal.waitFor();
  assert.equal(await page.evaluate(() => window.__quotaCalls), 3, "reopening must not query");
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  const trigger = page.getByRole("button", { name: "用量统计", exact: true });
  await page.evaluate(() => {
    const hub = window.__usage.hub;
    window.__ledgerScans = 0;
    const usageRecords = new Proxy(hub.getState().usageRecords, {
      ownKeys(target) {
        window.__ledgerScans++;
        return Reflect.ownKeys(target);
      },
    });
    hub.setState({ usageRecords });
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  assert.equal(await page.evaluate(() => window.__ledgerScans), 0, "closed viewer scanned usage");
  await page.evaluate(() => window.__usage.hub.setState({ detections: [] }));
  await trigger.click();
  await codex.getByText("缓存读取占比 50%", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  await page.evaluate(() => {
    const hub = window.__usage.hub;
    const context = Object.values(hub.getState().usageRecords).find((r) => r.scope === "context");
    hub.setState({ usageRecords: { context } });
  });
  await trigger.waitFor({ state: "hidden" });
  await page.evaluate(() =>
    window.__usage.hub.setState({ detections: [{ id: "codex", installed: true }] }),
  );
  await trigger.waitFor();
  await page.evaluate(() =>
    window.__usage.hub.setState({ usageRecords: {}, detections: [], providerInstances: [] }),
  );
  await page.getByRole("button", { name: "用量统计", exact: true }).waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    engine: "production UsageViewer/store in Chrome with controlled quota IPC",
    measuredUsage: true,
    measuredCacheRatio: true,
    cacheByModelProfile: true,
    contextOnlyCardHidden: true,
    emptyCachedBucketsHidden: true,
    noAutomaticQuery: true,
    lateUsageAfterCompletion: true,
    closedViewerSkipsLedger: true,
    historicalUsageWithoutInstalledCli: true,
    chatDeletionPreservesLedger: true,
    measuredQuotaWindows: true,
    transientErrorRetainsDatedResult: true,
    unavailableClearsWindows: true,
    responsiveThemes: true,
    keyboardClose: true,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/agent-install-research/usage-viewer-current-result.json",
    JSON.stringify(report, null, 2),
  );
  console.log("PASS", report);
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
