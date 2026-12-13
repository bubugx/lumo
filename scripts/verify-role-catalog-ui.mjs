import { build } from "vite";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const output = resolve("work/deploy/role-catalog-ui");
const source = `import React from'react';import{createRoot}from'react-dom/client';import{Roles,SettingsPage}from'./components/Management';import{useHub}from'./lib/store';import{ROLE_PRESETS}from'./lib/role-catalog';import'./styles.less';import'./theme.less';
useHub.setState({detections:[{id:'codex',installed:true}],save:async()=>{}});const root=createRoot(document.getElementById('root'));window.roleQa={count:ROLE_PRESETS.length,settings:()=>root.render(<SettingsPage/>)};root.render(<main style={{padding:32,maxWidth:1000,margin:'0 auto'}}><Roles/></main>);`;
await build({
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
  plugins: [
    {
      name: "role-catalog-entry",
      enforce: "pre",
      transform(code, id) {
        if (id === resolve("apps/desktop/src/main.tsx")) return source;
      },
    },
  ],
});
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = join(output, pathname === "/" ? "index.html" : pathname);
    if (!file.startsWith(output + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".woff2": "font/woff2",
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
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shots = resolve("work/deploy/screenshots");
await mkdir(shots, { recursive: true });
try {
  await page.goto("http://127.0.0.1:" + server.address().port);
  const expected = await page.evaluate(() => window.roleQa.count);
  await page.locator(".setting-row").first().waitFor();
  assert.equal(await page.locator(".setting-row").count(), expected);
  const search = page.getByRole("searchbox", { name: "搜索角色、职责或技能" });
  await search.fill("qa-only");
  assert.equal(await page.locator(".setting-row").count(), 1);
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  const identity = await page.locator("textarea").inputValue();
  assert.match(identity, /质量报告员/);
  assert.match(identity, /不修改产品代码或测试/);
  assert.match(identity, /职责：.*\n交付：.*\n边界：.*\n协作：/);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await search.fill("");
  await page.getByRole("combobox", { name: "角色分类" }).click();
  await page.getByRole("option", { name: "移动开发", exact: true }).click();
  assert.equal(await page.locator(".setting-row").count(), 4);
  await page.screenshot({ path: join(shots, "role-catalog-mobile-experts.png") });
  await search.fill("不存在的角色");
  await page.getByRole("status").filter({ hasText: "没有匹配的角色" }).waitFor();
  await search.fill("");
  await page.setViewportSize({ width: 480, height: 850 });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(shots, "role-catalog-narrow-dark.png") });
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.evaluate(() => window.roleQa.settings());
  const nav = page.getByRole("navigation", { name: "设置分类" });
  await nav.waitFor();
  assert.equal(await nav.getByRole("button", { name: "外部访问", exact: true }).count(), 0);
  await nav.getByRole("button", { name: "设备与协作", exact: true }).click();
  await page.locator(".devices-settings").waitFor();
  assert.equal(await page.locator(".control-mcp-settings").count(), 0);
  await page.screenshot({ path: join(shots, "settings-device-coordination.png") });
  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    roleCount: expected,
    engine: "production Roles/RoleForm/store in Chrome",
    skillSearch: true,
    categoryFilter: true,
    readableResponsibilitiesAndBoundaries: true,
    emptySearchFeedback: true,
    narrowDark: true,
    deviceCoordinationReplacesExternalAccess: true,
    checkedAt: new Date().toISOString(),
  };
  await writeFile(
    "work/agent-install-research/role-catalog-ui-result.json",
    JSON.stringify(report, null, 2),
  );
  console.log("PASS", report);
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
