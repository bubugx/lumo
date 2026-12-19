import { build } from "./lib/build-frontend.mjs";
import { createServer } from "node:http";
import { mkdir, writeFile, readFile, mkdtemp } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const output = await mkdtemp(join(process.env.LUMO_USAGE_TEMP_DIR || tmpdir(), "lumo-usage-ui-"));
const artifacts = resolve(process.env.LUMO_USAGE_ARTIFACT_DIR || "work/deploy/screenshots/usage");
const serve = process.argv.includes("--serve");
await mkdir(artifacts, { recursive: true });
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {UsageViewer} from './apps/desktop/src/components/UsageViewer';
import {ProviderInstancePicker} from './apps/desktop/src/components/ProviderAccounts';
import {useHub,handleEvent} from './apps/desktop/src/lib/store';
import {recordUsage} from './apps/desktop/src/lib/agent-usage';
import './apps/desktop/src/theme.less';
import './apps/desktop/src/styles.less';
function seedSmall(){
  let records=recordUsage({},'codex','',{scope:'thread',scopeId:'t',source:'codex',inputTokens:1200,outputTokens:300,totalTokens:1500,cachedInputTokens:900,reasoningOutputTokens:100});
  records=recordUsage(records,'claude','',{scope:'run',scopeId:'r',source:'claude',inputTokens:500,outputTokens:100,totalTokens:600,costUsd:0.02});
  records=recordUsage(records,'cursor','',{scope:'context',scopeId:'a',source:'acp',contextUsed:5000,contextWindow:20000});
  useHub.setState({usageRecords:records,providerInstances:[],agentQuotas:{codex:{source:'codex',updatedAt:1,limits:[{id:'missing',primary:null,secondary:null}]}},save:async()=>{},detections:[{id:'codex',installed:true}],sessions:[{id:'s',agentId:'codex',profileId:'',messages:[{id:'m',agentId:'codex',role:'assistant',status:'completed',blocks:[],runId:'late-usage'}]}]});
}
function seedLarge(){
  let records={};
  let usedInput=0,usedRead=0,usedOutput=0;
  const ratios=[0.94,0.96,0.98,0.95,0.97,0.99,0.93,0.98,0.96];
  const totalInput=1733584202,totalOutput=8683088,measuredInput=984032547,cacheRead=948392832;
  for(let i=0;i<14;i++){
    const input=i<9?Math.floor(measuredInput/10):i===9?measuredInput-usedInput:i<13?Math.floor((totalInput-measuredInput)/4):totalInput-usedInput;
    const output=i<13?Math.floor(totalOutput/14):totalOutput-usedOutput;
    const read=i<9?Math.floor(input*ratios[i]):i===9?cacheRead-usedRead:undefined;
    records=recordUsage(records,'codex',i<7?'':'high',{scope:'thread',scopeId:'large-'+i,inputTokens:input,outputTokens:output,totalTokens:input+output,...(read===undefined?{}:{cachedInputTokens:read})},Date.now()-(13-i)*86400000);
    usedInput+=input;usedOutput+=output;if(read!==undefined)usedRead+=read;
  }
  const sample=[12000,28000,15000,36000,22000,40000,18000,33000,27000,45000,23000,25220];
  sample.forEach((tokens,i)=>{records=recordUsage(records,'claude','',{scope:'run',scopeId:'claude-'+i,totalTokens:tokens,inputTokens:tokens-(i===11?826:0),outputTokens:i===11?826:0,costUsd:i===11?2.1564:0},Date.now()-(11-i)*86400000)});
  records=recordUsage(records,'codex','',{scope:'thread',scopeId:'team',inputTokens:31800000,outputTokens:200000,totalTokens:32000000,cachedInputTokens:25440000},Date.now(),'team');
  useHub.setState({usageRecords:records,agentQuotas:{},profiles:[{id:'high',name:'高推理配置'}],providerInstances:[{id:'team',agentId:'codex',name:'项目专用账号 · 较长的名称用于检查单行省略与完整提示'},{id:'empty',agentId:'claude',name:'备用账号'}],detections:[{id:'codex',installed:true},{id:'claude',installed:true}],save:async()=>{}});
}
window.__usage={hub:useHub,event:handleEvent,seedLarge};
const params=new URLSearchParams(location.search);
if(params.get('scenario')==='large')seedLarge();else seedSmall();
if(params.has('theme'))document.documentElement.dataset.theme=params.get('theme');
function Demo(){
  const [id,setId]=useState();
  const codex=useHub(s=>s.agents.find(a=>a.id==='codex'));
  return <><UsageViewer/><ProviderInstancePicker agent={codex} value={id} disabled={false} onChange={setId}/></>;
}
createRoot(document.getElementById('root')).render(<Demo/>);
if(params.has('open'))requestAnimationFrame(()=>document.querySelector('[aria-label="用量统计"]')?.click());`,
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
export const desktop=true;export const uid=()=>crypto.randomUUID();export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;export const errorText=e=>e.message||String(e);
window.__quotaCalls=[];
export async function call(command,args){
  if(command==='detect_agents')return args.agents.map(agent=>({id:agent.id, installed:true, readiness:'ready',detail:'登录状态检查通过'}));
  if(command!=='agent_quota')return null;
  const agent=args.agent;
  window.__quotaCalls.push([agent.id,agent.instanceId]);
  if(window.__quotaMode==='error')throw Error('额度服务暂不可用');
  if(window.__quotaMode==='unavailable')return{source:agent.id,reason:'此账号不提供订阅额度窗口',limits:[{id:'missing',primary:null,secondary:null}]};
  return{source:agent.id,limits:[{id:agent.id,primary:{usedPercent:agent.instanceId?40:92,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+3600},secondary:{usedPercent:25,windowDurationMins:10080,resetsAt:Math.floor(Date.now()/1000)+86400}}]};
}`,
        }));
      },
    },
  ],
});
await writeFile(
  resolve(output, "index.html"),
  '<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body style="padding:30px"><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
);
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = resolve(output, "." + (pathname === "/" ? "/index.html" : pathname));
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
await new Promise((done) =>
  server.listen(Number(process.env.LUMO_USAGE_PORT || 0), "127.0.0.1", done),
);
const url = `http://127.0.0.1:${server.address().port}`;
if (serve) {
  console.log(`UsageViewer preview: ${url}/?scenario=large&open=1`);
} else {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 820 },
      deviceScaleFactor: 2,
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url);
    const trigger = page.getByRole("button", { name: "用量统计", exact: true });
    await trigger.click();
    const modal = page.getByRole("dialog", { name: "用量统计", exact: true });
    await modal.waitFor();
    const codex = page.getByRole("article", { name: "Codex · 默认账号 用量", exact: true });
    const claude = page.getByRole("article", { name: "Claude Code · 默认账号 用量", exact: true });
    const cacheTrigger = codex.getByRole("button", {
      name: "查看 Codex · 默认账号 缓存明细",
      exact: true,
    });
    const cachePanel = page.getByRole("dialog", { name: "Codex · 默认账号 缓存明细", exact: true });
    const query = codex.getByRole("button", {
      name: "查询 Codex · 默认账号 订阅额度",
      exact: true,
    });
    const quotaPanel = page.getByRole("dialog", { name: "Codex · 默认账号 订阅额度", exact: true });
    const closePopover = async (panel) => {
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      assert(await modal.isVisible(), "closing a detail popover also closed the usage viewer");
    };
    const nextFrame = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    const checkLayout = async (width, height) => {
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
      const rows = await modal.locator(".usage-agent-row").evaluateAll((elements) =>
        elements.map((el) => ({
          height: el.getBoundingClientRect().height,
          columns: getComputedStyle(el).gridTemplateColumns.split(" ").length,
          numbersWrap: [...el.querySelectorAll(".usage-metric-main strong")].some(
            (number) => getComputedStyle(number).whiteSpace !== "nowrap",
          ),
          cellsOverflow: [...el.children].some(
            (cell) => cell.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom,
          ),
          metricsOverflow: [...el.querySelectorAll(".usage-metric-main")].some((metric) =>
            [...metric.children].some(
              (child) =>
                child.getBoundingClientRect().right > metric.getBoundingClientRect().right + 1,
            ),
          ),
        })),
      );
      for (const row of rows) {
        assert.equal(row.height, 104, "an agent row changed height");
        assert.equal(row.columns, 6, "an agent wrapped onto multiple grid rows");
        assert(!row.numbersWrap && !row.cellsOverflow, "usage numbers wrap or overflow their row");
        assert(!row.metricsOverflow, "a value or sparkline overlaps the next metric");
      }
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
    };
    for (const value of ["1,500", "1,200", "300"])
      await codex.getByText(value, { exact: true }).waitFor();
    await claude.getByText("600", { exact: true }).waitFor();
    await cacheTrigger.getByText("75%", { exact: true }).waitFor();
    await claude.getByText("未报告缓存", { exact: true }).waitFor();
    await claude.getByText("已报告费用 $0.0200", { exact: true }).waitFor();
    assert.equal(
      await modal.locator(".usage-agent-row").count(),
      2,
      "context occupancy creates a billed usage row",
    );
    assert.equal(await modal.locator(".usage-quota-list").count(), 0);
    assert.equal(
      await page.evaluate(() => window.__quotaCalls.length),
      0,
      "opening probes upstream",
    );
    assert.equal(
      await codex.locator(".usage-sparkline-tokens circle[r='2']").count(),
      1,
      "one sample must show a dot",
    );
    await cacheTrigger.click();
    await cachePanel.getByText("读取 900 / 输入 1,200 Token", { exact: true }).waitFor();
    await closePopover(cachePanel);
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
    await cacheTrigger.getByText("75%", { exact: true }).waitFor();
    await cacheTrigger.click();
    await cachePanel.getByText("仅含已报告缓存的输入", { exact: true }).waitFor();
    await closePopover(cachePanel);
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
    await cacheTrigger.getByText("50%", { exact: true }).waitFor();
    await cacheTrigger.click();
    await cachePanel.getByText("CLI 默认配置", { exact: true }).waitFor();
    await cachePanel.getByText("75% · 900 / 1,200（部分输入）", { exact: true }).waitFor();
    await cachePanel.getByText("自定义配置", { exact: true }).waitFor();
    await cachePanel.getByText("12.5% · 100 / 800", { exact: true }).waitFor();
    await closePopover(cachePanel);
    await query.click();
    await quotaPanel.getByRole("button", { name: "刷新额度" }).click();
    await quotaPanel.getByText("可用 8%", { exact: true }).waitFor();
    await quotaPanel.getByText("可用 75%", { exact: true }).waitFor();
    assert.equal(
      await quotaPanel
        .getByRole("progressbar", { name: "五小时额度已用比例" })
        .getAttribute("aria-valuenow"),
      "92",
    );
    await closePopover(quotaPanel);
    await page.evaluate(() => (window.__quotaMode = "error"));
    await query.click();
    await quotaPanel.getByRole("button", { name: "刷新额度" }).click();
    await quotaPanel.getByRole("alert").getByText("额度服务暂不可用", { exact: true }).waitFor();
    await quotaPanel.getByText("可用 8%", { exact: true }).waitFor();
    await closePopover(quotaPanel);
    await page.evaluate(() => (window.__quotaMode = "unavailable"));
    await query.click();
    await quotaPanel.getByRole("button", { name: "刷新额度" }).click();
    await quotaPanel.getByText("此账号不提供订阅额度窗口", { exact: true }).waitFor();
    assert.equal(
      await quotaPanel.locator(".usage-quota-list").count(),
      0,
      "unavailable response retains previous windows",
    );
    await closePopover(quotaPanel);
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    await trigger.click();
    await modal.waitFor();
    assert.equal(
      await page.evaluate(() => window.__quotaCalls.length),
      3,
      "reopening queries upstream",
    );
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    await page.evaluate(() => {
      const hub = window.__usage.hub;
      window.__ledgerScans = 0;
      hub.setState({
        usageRecords: new Proxy(hub.getState().usageRecords, {
          ownKeys(target) {
            window.__ledgerScans++;
            return Reflect.ownKeys(target);
          },
        }),
      });
    });
    await nextFrame();
    assert.equal(await page.evaluate(() => window.__ledgerScans), 0, "closed viewer scans usage");
    await page.evaluate(() => window.__usage.hub.setState({ detections: [] }));
    await trigger.click();
    await cacheTrigger.getByText("50%", { exact: true }).waitFor();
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
    await trigger.click();
    assert.equal(await codex.locator('strong[title="暂无任务返回的 Token 用量"]').count(), 3);
    assert.equal(
      await codex.locator(".usage-sparkline").count(),
      0,
      "unknown usage creates a trend",
    );
    await checkLayout(1280, 820);
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    await page.evaluate(() =>
      window.__usage.hub.setState({ usageRecords: {}, detections: [], providerInstances: [] }),
    );
    await trigger.waitFor({ state: "hidden" });

    await page.evaluate(() => window.__usage.seedLarge());
    await trigger.click();
    await codex.getByText("17.42亿", { exact: true }).waitFor();
    await codex.getByText("17.34亿", { exact: true }).waitFor();
    await codex.getByText("868.31万", { exact: true }).waitFor();
    await cacheTrigger.getByText("96.4%", { exact: true }).waitFor();
    assert.equal(
      await codex.locator("strong[title='1,742,267,290 Token']").count(),
      1,
      "full precision is missing",
    );
    assert.deepEqual(
      await modal
        .locator(".usage-agent-row")
        .evaluateAll((rows) => rows.map((el) => el.getAttribute("aria-label"))),
      [
        "Codex · 默认账号 用量",
        "Codex · 项目专用账号 · 较长的名称用于检查单行省略与完整提示 用量",
        "Claude Code · 默认账号 用量",
        "Claude Code · 备用账号 用量",
      ],
    );
    assert.equal(await codex.locator(".usage-sparkline-tokens .usage-sparkline-hit").count(), 14);
    assert.equal(
      await codex.locator(".usage-sparkline-cacheRatio .usage-sparkline-hit").count(),
      10,
    );
    assert.equal(
      await claude.locator(".usage-sparkline-cacheRatio").count(),
      0,
      "missing cache becomes a zero-hit curve",
    );
    await page.evaluate(() => (window.__quotaMode = "success"));
    await modal.getByRole("button", { name: "刷新全部额度" }).click();
    await codex.getByText("最低可用 8%", { exact: true }).waitFor();
    const team = modal.getByRole("article", { name: /Codex · 项目专用账号/ });
    await team.getByText("最低可用 60%", { exact: true }).waitFor();
    assert.deepEqual(
      (await page.evaluate(() => window.__quotaCalls.slice(-4)))
        .map(([agent, id]) => `${agent}:${id || ""}`)
        .sort(),
      ["claude:", "claude:empty", "codex:", "codex:team"],
    );
    for (const [width, height, theme] of [
      [1280, 820, "light"],
      [1280, 820, "dark"],
      [850, 720, "light"],
      [393, 852, "light"],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
        document.querySelector(".usage-agent-list").scrollLeft = 0;
      }, theme);
      await nextFrame();
      await checkLayout(width, height);
      const scrolls = await modal
        .locator(".usage-agent-list")
        .evaluate((el) => el.scrollWidth > el.clientWidth);
      assert.equal(scrolls, width < 1100, "horizontal scrolling does not match available width");
      await page.screenshot({ path: resolve(artifacts, `usage-${width}-${theme}.png`) });
      if (width === 393) {
        await modal.locator(".usage-agent-list").evaluate((el) => (el.scrollLeft = el.scrollWidth));
        await nextFrame();
        await checkLayout(width, height);
        await page.screenshot({ path: resolve(artifacts, "usage-393-scrolled.png") });
        await page.evaluate(() => (window.__quotaMode = "success"));
        await query.click();
        await quotaPanel.getByText("可用 8%", { exact: true }).waitFor();
        const bounds = await quotaPanel.boundingBox();
        assert(
          bounds.x >= 0 &&
            bounds.x + bounds.width <= width &&
            bounds.y >= 0 &&
            bounds.y + bounds.height <= height,
        );
        await closePopover(quotaPanel);
      }
    }
    await page.setViewportSize({ width: 1280, height: 820 });
    await modal.locator(".usage-agent-list").evaluate((el) => (el.scrollLeft = 0));
    await cacheTrigger.click();
    await cachePanel
      .getByText("读取 948,392,832 / 输入 984,032,547 Token", { exact: true })
      .waitFor();
    await cachePanel.getByText("高推理配置", { exact: true }).waitFor();
    await page.screenshot({ path: resolve(artifacts, "usage-cache-details.png") });
    await closePopover(cachePanel);
    await page.locator(".usage-trend-note").focus();
    await page.getByRole("tooltip").waitFor();
    await page.locator(".usage-agent-list").focus();
    await page.evaluate(() => {
      const hub = window.__usage.hub;
      hub.setState({
        usageRecords: {
          ...hub.getState().usageRecords,
          high: {
            agentId: "claude",
            profileId: "",
            scope: "run",
            scopeId: "high",
            source: "claude",
            firstSeen: Date.now(),
            updatedAt: Date.now(),
            inputTokens: 2000000000,
            totalTokens: 2000000000,
            cachedInputTokens: 0,
            cacheReportedInputTokens: 2000000000,
          },
        },
      });
    });
    await nextFrame();
    assert.equal(
      await modal.locator(".usage-agent-row").first().getAttribute("aria-label"),
      "Claude Code · 默认账号 用量",
      "live usage did not reorder rows",
    );
    await claude
      .getByRole("button", { name: "查看 Claude Code · 默认账号 缓存明细", exact: true })
      .getByText("0%", { exact: true })
      .waitFor();
    assert.equal(
      await claude.locator(".usage-sparkline-cacheRatio .usage-sparkline-hit").count(),
      1,
      "measured zero cache was hidden",
    );
    await page.evaluate(() => {
      const hub = window.__usage.hub;
      const record = hub.getState().usageRecords.high;
      hub.setState({
        usageRecords: {
          ...hub.getState().usageRecords,
          high: {
            ...record,
            totalTokens: 999999000000,
            inputTokens: 999999000000,
            cacheReportedInputTokens: 999999000000,
          },
        },
      });
    });
    await nextFrame();
    await checkLayout(1280, 820);
    assert.deepEqual(errors, []);
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
    await page.getByRole("combobox", { name: "选择账号实例" }).click();
    await page.getByText("管理账号…", { exact: true }).click();
    const accounts = page.getByRole("dialog", { name: "Codex 账号管理" });
    await accounts.getByText("可用 8%", { exact: true }).waitFor();
    await accounts.getByRole("textbox", { name: "新账号名称" }).fill("工作账号");
    await accounts.getByRole("button", { name: "新增账号" }).click();
    await accounts.getByRole("button", { name: "检查登录" }).click();
    await accounts.getByText("登录状态检查通过", { exact: true }).waitFor();
    await accounts.getByRole("button", { name: "刷新额度" }).click();
    await accounts.getByText("可用 60%", { exact: true }).waitFor();
    await page.screenshot({ path: resolve(artifacts, "account-management.png") });
    await accounts.getByRole("textbox", { name: "账号实例名称" }).fill("新工作账号");
    await accounts.getByRole("button", { name: "保存名称" }).click();
    await accounts.getByRole("button", { name: "关闭弹窗" }).click();
    await page.getByRole("combobox", { name: "选择账号实例" }).click();
    await page.getByText("新工作账号", { exact: true }).click();
    await page.getByRole("combobox", { name: "选择账号实例" }).getByText("新工作账号").waitFor();
    await trigger.click();
    await modal
      .getByRole("article", { name: "Codex · 新工作账号 用量" })
      .getByText("最低可用 60%", { exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
    const report = {
      passed: true,
      engine: "Production UsageViewer and store in Chrome; controlled usage fixtures and quota IPC",
      assertions: [
        "Chinese units and full precision",
        "descending and live usage ordering",
        "one fixed-height row per account",
        "inline token and cache curves",
        "single-point and unknown trends",
        "cache evidence and profile details",
        "no automatic quota requests",
        "quota success, error and unavailable",
        "late usage and preserved ledger",
        "closed viewer avoids ledger scans",
        "historical usage without installed CLI",
        "context-only trigger hidden",
        "light and dark themes",
        "desktop, 850px and 393px layouts",
        "contained horizontal scroll",
        "narrow-screen quota popover",
        "keyboard popover and modal dismissal",
        "batch refresh reads the default and named accounts independently",
        "account creation, status, rename and selection through the account picker",
      ],
      screenshots: [
        "usage-1280-light.png",
        "usage-1280-dark.png",
        "usage-850-light.png",
        "usage-393-light.png",
        "usage-393-scrolled.png",
        "usage-cache-details.png",
        "account-management.png",
      ],
      pageErrors: errors,
      checkedAt: new Date().toISOString(),
    };
    await writeFile(resolve(artifacts, "usage-verification.json"), JSON.stringify(report, null, 2));
    console.log("PASS", JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
    await new Promise((done) => server.close(done));
  }
}
