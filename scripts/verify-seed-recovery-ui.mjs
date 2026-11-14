import { build } from "vite";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const output = resolve("work/deploy/seed-recovery-ui"),
  shots = resolve("work/deploy/screenshots");
const source = `
import React from'react';import{createRoot}from'react-dom/client';import*as Dialog from'@radix-ui/react-dialog';import{CheckpointSeedRecovery}from'./components/CheckpointSeedRecovery';import{useHub}from'./lib/store';import'./styles.css';import'./theme.css';import'./checkpoints.css';
useHub.setState({page:'workbench',activeSession:'qa',sessions:[]});window.resolved=0;
createRoot(document.getElementById('root')).render(<Dialog.Root open><Dialog.Portal><Dialog.Overlay className="modal-shade"/><Dialog.Content className="modal checkpoint-recovery-modal" aria-describedby="description"><div className="modal-header"><Dialog.Title>工作区恢复</Dialog.Title></div><Dialog.Description id="description">处理未完成恢复和送达情况不确定的任务。</Dialog.Description><CheckpointSeedRecovery records={[{id:'restore',sessionId:'deleted',runId:'uncertain'}]} onResolved={()=>window.resolved++}/></Dialog.Content></Dialog.Portal></Dialog.Root>);
`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "seed-recovery-entry",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(
        new URL(req.url, "http://localhost").pathname,
      ),
      file = join(output, pathname === "/" ? "index.html" : pathname);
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
  page = await browser.newPage({ viewport: { width: 1100, height: 820 } }),
  errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await mkdir(shots, { recursive: true });
const bounds = async () => {
  const r = await page
      .locator(".checkpoint-recovery-modal")
      .evaluate((el) => ({
        x: el.getBoundingClientRect().x,
        y: el.getBoundingClientRect().y,
        w: el.getBoundingClientRect().width,
        h: el.getBoundingClientRect().height,
        sw: el.scrollWidth,
        cw: el.clientWidth,
      })),
    v = page.viewportSize();
  assert(
    r.x >= 8 &&
      r.y >= 8 &&
      r.x + r.w <= v.width - 8 &&
      r.y + r.h <= v.height - 8,
    "modal outside viewport",
  );
  assert(r.sw <= r.cw, "horizontal overflow");
};
try {
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page
    .getByRole("button", { name: "停止使用此原生上下文", exact: true })
    .waitFor();
  await bounds();
  await page.screenshot({ path: join(shots, "seed-recovery-light.png") });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({ path: join(shots, "seed-recovery-dark.png") });
  await page.setViewportSize({ width: 480, height: 760 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "light"));
  await page
    .getByRole("button", { name: "停止使用此原生上下文", exact: true })
    .click();
  await page
    .getByRole("alertdialog", { name: "确认停止使用原生上下文" })
    .waitFor();
  await bounds();
  await page.screenshot({ path: join(shots, "seed-recovery-narrow.png") });
  await page.getByRole("button", { name: "保留现场", exact: true }).click();
  assert.equal(await page.getByRole("alertdialog").count(), 0);
  assert.equal(await page.evaluate(() => window.resolved), 0);
  await page
    .getByRole("button", { name: "停止使用此原生上下文", exact: true })
    .click();
  await page
    .getByRole("button", { name: "已核对，停止使用", exact: true })
    .click();
  await page
    .getByRole("alert")
    .filter({ hasText: "本机执行记录尚未连接" })
    .waitFor();
  assert.equal(
    await page.evaluate(() => window.resolved),
    0,
    "failed sync must not acknowledge the record",
  );
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    engine: "Chrome / production seed recovery component fixture",
    themes: true,
    narrowBounds: true,
    explicitConfirmation: true,
    cancelPreservesRecord: true,
    syncFailureVisible: true,
    missingSessionReachable: true,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/agent-install-research/seed-recovery-ui-result.json",
    JSON.stringify(report, null, 2),
  );
  console.log("PASS", report);
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
