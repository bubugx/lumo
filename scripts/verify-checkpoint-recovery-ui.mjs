import { build } from "vite";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/deploy/checkpoint-recovery-ui");
const source = `
import React from'react';import{createRoot}from'react-dom/client';import*as Dialog from'@radix-ui/react-dialog';import{CheckpointRestore}from'./components/CheckpointRestore';import{WorkspaceCode}from'./components/WorkspaceCode';import{useHub}from'./lib/store';import'./styles.css';import'./theme.css';import'./checkpoints.css';
window.restoreViews=[{id:'r',sessionId:'qa',runId:'run',phase:'recovery-required',detail:'上次文件恢复尚未完成。已保护此工作区，请先处理救援恢复。',rescueSaved:true,completed:false,canPublish:false,canCompensate:true,canAbandon:false}];
useHub.setState({page:'workbench',activeSession:'qa',sessions:[]});
function Root(){const[dark,setDark]=React.useState(false);React.useEffect(()=>{const o=new MutationObserver(()=>setDark(document.documentElement.dataset.theme==='dark'));o.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});return()=>o.disconnect()},[]);return <Dialog.Root open><Dialog.Portal><Dialog.Overlay className="modal-shade"/><Dialog.Content className="modal checkpoint-modal" aria-describedby="desc"><div className="modal-header"><Dialog.Title>文件检查点</Dialog.Title></div><Dialog.Description id="desc" className="checkpoint-description">保存执行前后的工作区原始文件，保留原有暂存和未暂存修改。</Dialog.Description><div className="checkpoint-summary"><span>3 个文件变化</span><span className="checkpoint-counts">执行前 4 个文件 · 执行后 4 个文件</span></div><div className="checkpoint-workspace"><nav aria-label="变更文件"><button className="active"><span>src/viewer.tsx</span><small>修改</small></button><button><span>src/theme.css</span><small>新增</small></button><button><span>docs/legacy.md</span><small>删除</small></button></nav><div className="checkpoint-code"><WorkspaceCode path="src/viewer.tsx" original={'export const title = "查看器";\\n'} value={'export const title = "项目查看器";\\nexport const preview = true;\\n'} dark={dark}/></div></div><CheckpointRestore sessionId="qa" runId="run" fingerprint="fixture" ready={false} onPrepare={()=>{}}/><p className="checkpoint-footer">恢复前核验原生会话边界，保留原会话和救援快照。</p></Dialog.Content></Dialog.Portal></Dialog.Root>};createRoot(document.getElementById('root')).render(<Root/>);
`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "restore-ui-entry",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
        if (id === resolve("apps/desktop/src/lib/bridge.ts"))
          return code
            .replace(
              "export const desktop = isTauri();",
              "export const desktop = true;",
            )
            .replace(
              "  if (desktop) {",
              `  if(command === "task_checkpoint_restores") return (window as any).restoreViews as T;\n  if (desktop) {`,
            );
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname,
    );
    const file = join(output, pathname === "/" ? "index.html" : pathname);
    if (!file.startsWith(output + "/")) throw Error("bad path");
    const bytes = await readFile(file);
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
      }[extname(file)] || "application/octet-stream",
    );
    res.end(bytes);
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ headless: true, channel: "chrome" }),
  page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const shots = resolve("work/deploy/screenshots");
await mkdir(shots, { recursive: true });
const bounds = async () => {
  const result = await page
    .locator(".checkpoint-modal")
    .evaluate((el) => ({
      x: el.getBoundingClientRect().x,
      y: el.getBoundingClientRect().y,
      w: el.clientWidth,
      s: el.scrollWidth,
      h: el.getBoundingClientRect().height,
    }));
  const viewport = page.viewportSize();
  assert(
    result.x >= 8 &&
      result.y >= 8 &&
      result.x + result.w <= viewport.width - 8 &&
      result.y + result.h <= viewport.height - 8,
    "modal escaped viewport",
  );
  assert(result.s <= result.w, "modal horizontal overflow");
  await page
    .getByRole("button", { name: "救援补偿", exact: true })
    .waitFor({ state: "visible" });
};
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await bounds();
  assert.equal(
    await page
      .getByRole("button", { name: "恢复到本轮之前", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(
    await page
      .getByRole("button", { name: "继续核验并发布", exact: true })
      .count(),
    0,
  );
  await page.screenshot({ path: join(shots, "checkpoint-recovery-light.png") });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.locator("[data-color-mode=dark]").waitFor();
  await page.screenshot({ path: join(shots, "checkpoint-recovery-dark.png") });
  await page.setViewportSize({ width: 480, height: 760 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page.locator("[data-color-mode=light]").waitFor();
  await bounds();
  await page.getByRole("button", { name: "救援补偿", exact: true }).click();
  await page.getByRole("alertdialog", { name: "确认救援补偿" }).waitFor();
  await bounds();
  await page.screenshot({
    path: join(shots, "checkpoint-recovery-narrow.png"),
  });
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("alertdialog").waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    engine: "Chrome / production recovery component and code viewer fixture",
    darkAndLight: true,
    narrowBounds: true,
    codeDiffTheme: true,
    unsafePublishHidden: true,
    restoreRequiresEligibility: true,
    explicitCompensationConfirm: true,
    confirmCancel: true,
    screenshots: [
      "checkpoint-recovery-light.png",
      "checkpoint-recovery-dark.png",
      "checkpoint-recovery-narrow.png",
    ],
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/agent-install-research/restore-coordinator-ui-result.json",
    JSON.stringify(report, null, 2),
  );
  console.log("PASS", report);
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
