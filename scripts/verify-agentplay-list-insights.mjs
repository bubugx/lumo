import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const out = resolve("work/deploy/agentplay-refinement-2026-11-15/ui");
await mkdir(out, { recursive: true });
const panel = await readFile("plugins/agentplay/panel.html", "utf8"),
  script = await readFile("plugins/agentplay/index.js", "utf8");
const titles = [
  "每天检查任务执行",
  "我要做一个记账助手的应用，请帮我设计实现完整的产品需求、架构与交付方案",
  "本机 Design 验收：请在客户端完整检查设计预览",
  "办公工具实际验收：通过 Lumo 操作应用、创建文稿并验证交付结果",
];
const catalog = {
  sessions: Array.from({ length: 18 }, (_, i) => {
    const at = Date.parse("2026-11-15T02:00:00Z") - Math.floor(i / 3) * 86400000 - i * 60000,
      runId = "run-" + i,
      id = "session-" + i;
    return {
      id,
      title: titles[i % 4] + (i > 3 ? " · " + (i + 1) : ""),
      records: [
        {
          kind: "start",
          at,
          runId,
          sessionId: id,
          agentId: i % 3 ? "codex" : "claude-code",
          cwd: "/fixture/f697f0b3-2ab9-432d-90aa-6fcd904088eb",
        },
        ...Array.from({ length: 4 }, (_, k) => ({
          kind: "tool",
          at: at + 1000 * (k + 1),
          runId,
          sessionId: id,
          id: "tool-" + k,
          tool: k % 2 ? "Edit" : "Read",
          path: "report.md",
          error: i % 4 === 1 && k === 3,
          status: i % 4 === 1 && k === 3 ? "failed" : "completed",
        })),
        { kind: "done", at: at + 181000 + i * 10000, runId, sessionId: id, status: "completed" },
      ],
    };
  }),
};
const storage = new Map(),
  calls = {};
const invoke = async (method, args) => {
  calls[method] = (calls[method] || 0) + 1;
  if (method === "storage.get") return storage.get(args.key) || null;
  if (method === "storage.set") {
    storage.set(args.key, args.value);
    return null;
  }
  if (method === "execution.projects")
    return [
      {
        path: "/fixture/f697f0b3-2ab9-432d-90aa-6fcd904088eb",
        name: "f697f0b3-2ab9-432d-90aa-6fcd904088eb",
      },
    ];
  if (method === "execution.project.status") throw Error("项目权限查询不能阻塞统计");
  if (method === "execution.catalog") return catalog;
  if (method === "execution.journals") return [];
  throw Error(method);
};
const escape = (text) => text.replace(/<\/script/gi, "<\\/script");
function markup(drop) {
  const boot = `window.__dropStats=${drop};window.__requests=[];const RawWorker=Worker;window.Worker=class extends RawWorker{postMessage(data,...rest){if(data.path)window.__requests.push({path:data.path,at:performance.now()});if(window.__dropStats&&data.path?.startsWith('/api/stats'))return;return super.postMessage(data,...rest)}};let seq=0;const pending=new Map();window.lumo={invoke:(method,args={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});parent.postMessage({rpc:true,id,method,args},'*')})};addEventListener('message',e=>{const p=pending.get(e.data?.id);if(p){pending.delete(e.data.id);e.data.error?p.reject(Error(e.data.error)):p.resolve(e.data.result)}});`;
  const html = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'nonce-test';style-src 'unsafe-inline';font-src data:;img-src data: blob:;worker-src blob:">${panel}<script nonce="test">${escape(boot + script)}</script>`;
  return `<body style="margin:0;height:100vh"><iframe title="执行分析" style="width:100%;height:100%;border:0" sandbox="allow-scripts allow-forms"></iframe><script>addEventListener('message',async e=>{if(!e.data?.rpc)return;const response=await fetch('/rpc',{method:'POST',body:JSON.stringify(e.data)});e.source.postMessage(await response.json(),'*')});document.querySelector('iframe').srcdoc=${escape(JSON.stringify(html))};</script>`;
}
const server = createServer(async (req, res) => {
  if (req.url === "/rpc") {
    let body = "";
    for await (const part of req) body += part;
    const { id, method, args } = JSON.parse(body);
    res.setHeader("Content-Type", "application/json");
    try {
      res.end(JSON.stringify({ id, result: await invoke(method, args) }));
    } catch (e) {
      res.end(JSON.stringify({ id, error: e.message }));
    }
  } else {
    res.setHeader("Content-Type", "text/html");
    res.end(markup(req.url.includes("drop")));
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true }),
  errors = [],
  checks = [],
  measurements = [];
try {
  for (const [width, theme] of [
    [1920, "light"],
    [1100, "light"],
    [1100, "dark"],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("http://127.0.0.1:" + server.address().port);
    const f = page.frameLocator("iframe");
    const nav = f.locator(".agentplay-session-list");
    await nav.locator(".agentplay-session-row").first().waitFor();
    const frame = page.frames().find((f) => f.parentFrame());
    if (theme === "dark") {
      await page
        .locator("iframe")
        .evaluate((el) => el.contentWindow.postMessage({ scheme: "dark" }, "*"));
      await frame.waitForFunction(() => document.documentElement.classList.contains("dark"));
    }
    assert.equal(await nav.locator(".agentplay-session-row").count(), 18);
    assert((await nav.locator(".agentplay-session-errors").count()) > 0);
    assert(!(await nav.innerText()).includes("f697f0b3"));
    assert.equal(await nav.getByText("打开", { exact: true }).count(), 0);
    const geometry = await nav.evaluate((nav) => ({
      rows: [...nav.querySelectorAll(".agentplay-session-row")].map((r) => ({
        height: r.getBoundingClientRect().height,
        overflow: r.scrollWidth > r.clientWidth,
      })),
      scrollable:
        nav.querySelector(".agentplay-session-scroll").scrollHeight >
        nav.querySelector(".agentplay-session-scroll").clientHeight,
    }));
    assert(
      geometry.rows.every((r) => r.height <= 100 && !r.overflow),
      JSON.stringify(geometry),
    );
    assert(geometry.scrollable);
    await nav.locator(".agentplay-session-select").nth(1).click();
    await nav
      .locator(".agentplay-session-select[aria-current=true]")
      .filter({ hasText: titles[1] })
      .waitFor();
    assert(await nav.isVisible());
    await page.screenshot({ path: join(out, `sessions-${width}-${theme}.png`) });
    await nav.locator(".agentplay-session-open").nth(1).click();
    await nav.waitFor({ state: "hidden" });
    checks.push(`${width}/${theme} compact rows, selection and detail action`);
    const start = performance.now();
    await f.getByRole("button", { name: "统计洞察", exact: true }).click();
    await f.locator("main h2").first().waitFor();
    const ms = Math.round(performance.now() - start);
    assert(ms < 3000, `统计首屏 ${ms}ms`);
    assert.equal(await f.locator('[aria-label="正在汇总执行统计"]').count(), 0);
    measurements.push({ width, theme, statsFirstScreenMs: ms, ...geometry });
    await page.screenshot({ path: join(out, `insights-${width}-${theme}.png`) });
    await page.close();
  }
  assert.equal(calls["execution.project.status"] || 0, 0);
  checks.push("项目授权状态查询不在会话/统计读取链路中");
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/?drop=1");
  const f = page.frameLocator("iframe");
  await f.locator(".agentplay-session-row").first().waitFor();
  const start = performance.now();
  await f.getByRole("button", { name: "统计洞察", exact: true }).click();
  await f.getByRole("button", { name: "重新加载统计", exact: true }).waitFor({ timeout: 26000 });
  const timeoutMs = Math.round(performance.now() - start);
  assert(timeoutMs >= 19000 && timeoutMs < 25000);
  await page.screenshot({ path: join(out, "insights-timeout.png") });
  const frame = page.frames().find((f) => f.parentFrame());
  await frame.evaluate(() => (window.__dropStats = false));
  await f.getByRole("button", { name: "重新加载统计", exact: true }).click();
  await f.locator("main h2").first().waitFor();
  assert.equal(await f.getByRole("button", { name: "重新加载统计", exact: true }).count(), 0);
  checks.push("丢失 Worker 回复后约 20 秒退出骨架屏；点击重试恢复图表，无需重开插件");
  await page.close();
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    checks,
    measurements,
    timeoutMs,
    calls,
    errors,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(join(out, "result.json"), JSON.stringify(report, null, 2));
  console.log(report);
} finally {
  await browser.close();
  server.close();
}
