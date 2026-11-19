import { build } from "vite";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/deploy/memory-ui");
await mkdir("work/deploy/screenshots", { recursive: true });
const settings = {
  enabled: true,
  recallEnabled: true,
  compactHistory: true,
  recallBudget: 900,
  retentionDays: 90,
  extractionProfileId: "",
};
const facts = Array.from({ length: 14 }, (_, i) => ({
  id: "f" + i,
  scope: i % 3 === 0 ? "" : "project",
  kind: i % 3 === 0 ? "persona" : i % 3 === 1 ? "instruction" : "episodic",
  content:
    [
      "用户希望默认使用中文回复，并保持表达简洁清楚。",
      "本项目使用 pnpm 管理依赖，并在发布前验证。",
      "登录缓存的有效期为十分钟，已完成过期流程测试。",
    ][i % 3] + ` 记录${i + 1}`,
  priority: 80,
  confidence: i === 1 ? 0.7 : 1,
  state: i === 1 ? "candidate" : i === 2 ? "disabled" : "active",
  createdAt: 1794310000000,
  updatedAt: 1794310000000,
  lastUsed: 0,
  uses: 4,
  pinned: false,
}));
const turns = Array.from({ length: 6 }, (_, i) => ({
  id: "t" + i,
  sessionId: "session",
  messageId: "m" + i,
  scope: "project",
  project: "Lumo",
  userText: "请修复登录缓存并验证移动端的使用流程 " + i,
  assistantText: "已修复缓存过期逻辑，并完成登录、注销与重复登录测试。",
  summary:
    i % 2 === 0
      ? "整理经验：登录时刷新 TTL；移动端待核验。"
      : "本地摘录：登录缓存过期测试通过。",
  summaryMethod: i % 2 === 0 ? "agent" : "extractive",
  tools: JSON.stringify([
    { name: "读取文件" },
    { name: "编辑文件" },
    { name: "终端测试" },
  ]),
  status: "succeeded",
  createdAt: 1794310000000,
  analyzed: true,
  detail: "",
}));
const fixture = {
  settings,
  facts,
  turns,
  edges: facts.map((f, i) => ({
    source: "turn:t" + (i % 6),
    target: "fact:" + f.id,
  })),
  projects: [{ id: "project", name: "Lumo", turns: 6 }],
  total: facts.length,
  page: 0,
  stats: {
    summaries: 6,
    recalledScenes: 4,
    active: 12,
    candidates: 1,
    turns: 6,
    pinned: 0,
    vectors: 0,
    errors: 0,
    recallTokens: 192,
    sourceTokens: 3500,
    recalls: 12,
  },
};
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true },
  plugins: [
    {
      name: "memory-ui-fixture",
      enforce: "pre",
      resolveId(source, importer) {
        if (
          /(?:^|\/)bridge$/.test(source) &&
          importer?.includes("/apps/desktop/src/")
        )
          return "\0memory-bridge";
        if (source === "@tauri-apps/api/event") return "\0memory-events";
      },
      load(id) {
        if (id === "\0memory-events")
          return "export const listen=async()=>()=>{};export const emit=async()=>{};";
        if (id === "\0memory-bridge")
          return `export const desktop=false;export const uid=()=>crypto.randomUUID();export const errorText=e=>e.message||String(e);export const formatTime=()=>'';export const chooseDirectory=async()=>null;export const chooseFile=async()=>null;const data=${JSON.stringify(fixture)};window.__memory=data;export async function call(command,args={}){if(command==='memory_overview'){const filter=args.filter||{};const v=structuredClone(data);v.facts=v.facts.filter(f=>(filter.scope==null||f.scope===filter.scope)&&(!filter.kind||f.kind===filter.kind)&&(!filter.state||f.state===filter.state)&&(!filter.query||f.content.includes(filter.query)));if(filter.query)v.turns=v.turns.filter(t=>t.userText.includes(filter.query));v.total=v.facts.length;return v;}if(command==='memory_detail'){if(args.id.startsWith('fact:'))return{kind:'fact',fact:data.facts.find(f=>'fact:'+f.id===args.id),evidence:[{...data.turns[0],quote:'用户希望默认使用中文回复'}]};return{kind:'turn',turn:data.turns.find(t=>'turn:'+t.id===args.id)};}if(command==='memory_configure'){data.settings=args.settings;return args.settings;}if(command==='memory_prune')return{facts:2,turns:1};if(command==='memory_mutate'){const f=data.facts.find(f=>'fact:'+f.id===args.id);if(args.action==='accept')f.state='active';if(args.action==='pin')f.pinned=true;return{ok:true};}if(command==='memory_prepare_embeddings')return 14;if(command==='save_state')return;throw Error(command);}`;
      },
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx"))
          return `import React from'react';import{createRoot}from'react-dom/client';import{MemorySettings}from'./components/MemorySettings';import'./styles.css';import'./theme.css';createRoot(document.getElementById('root')).render(<main style={{height:'100%',overflow:'auto',padding:32}}><MemorySettings/></main>);`;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const path = resolve(
      output,
      "." + decodeURIComponent((req.url || "/").split("?")[0]),
    );
    if (!path.startsWith(output + "/") && path !== output) throw Error("path");
    const file = path === output ? join(output, "index.html") : path;
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "application/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(await readFile(file));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const checks = [];
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator(".memory-node.fact").first().waitFor();
  assert.equal(await page.locator(".memory-node.fact").count(), 14);
  assert.equal(await page.locator(".memory-node.turn").count(), 6);
  checks.push("bounded_relation_graph");
  await page.locator(".memory-node.fact").first().click();
  await page.locator(".memory-evidence blockquote").waitFor();
  await page.getByRole("button", { name: "固定", exact: true }).click();
  await page.getByRole("button", { name: "取消固定", exact: true }).waitFor();
  checks.push("graph_evidence_and_pin");
  await page.locator(".memory-node.turn").first().click();
  await page
    .getByText("整理经验：登录时刷新 TTL；移动端待核验。", { exact: true })
    .waitFor();
  await page
    .getByText("Agent 整理的历史经验，已关联实际完成回执。", { exact: false })
    .waitFor();
  await page.getByText("6 个已整理摘要", { exact: true }).waitFor();
  checks.push("consolidated_summary_and_provenance");
  await page.locator(".memory-node.fact").first().click();
  await page.screenshot({
    path: "work/deploy/screenshots/memory-graph-light.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "记忆设置", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  assert.equal(await page.getByRole("checkbox").count(), 3);
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  checks.push("settings_dialog_and_compaction_control");
  await page.getByRole("button", { name: "关闭记忆详情" }).click();
  await page.getByRole("searchbox").fill("记录2");
  await page.waitForTimeout(350);
  assert.equal(await page.locator(".memory-node.fact").count(), 1);
  checks.push("memory_search");
  await page.getByRole("searchbox").fill("");
  await page.waitForTimeout(350);
  await page.getByRole("button", { name: "记忆列表", exact: true }).click();
  await page.locator(".memory-list button").nth(1).click();
  await page.getByRole("button", { name: "确认收录", exact: true }).click();
  await page.getByRole("button", { name: "停用召回", exact: true }).waitFor();
  checks.push("candidate_review");
  await page.getByRole("button", { name: "关闭记忆详情" }).click();
  await page.getByRole("button", { name: "关系图谱", exact: true }).click();
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({
    path: "work/deploy/screenshots/memory-graph-dark.png",
    fullPage: true,
  });
  checks.push("dark_graph");
  await page.setViewportSize({ width: 1050, height: 760 });
  await page.locator(".memory-node.fact").first().click();
  await page.locator(".memory-detail").waitFor();
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: "work/deploy/screenshots/memory-graph-compact.png",
    fullPage: true,
  });
  checks.push("compact_no_page_overflow");
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    checks,
    errors,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/deploy/memory-ui-result.json",
    JSON.stringify(report, null, 2),
  );
  console.log(report);
} finally {
  await browser.close();
  server.close();
}
