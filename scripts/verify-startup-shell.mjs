// Static boot feedback must be visible even while the application JS cannot load.
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";
import assert from "node:assert/strict";
const dist = resolve("work/client-startup/dist");
const server = createServer(async (req, res) => {
  try {
    const path = resolve(dist, "." + new URL(req.url, "http://localhost").pathname);
    const file = path === dist ? dist + "/index.html" : path;
    if (!file.startsWith(dist + "/")) throw Error();
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(file)] ||
        "application/octet-stream",
    );
    let data = await readFile(file);
    if (extname(file) === ".html")
      data = Buffer.from(data.toString().replace('<script src="/startup-probe.js"></script>', ""));
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await page.route("**/*.js", (route) => route.abort());
  await page.goto("http://127.0.0.1:" + server.address().port);
  const screen = page.getByRole("status", { name: "正在启动 Lumo" });
  await screen.waitFor();
  assert.equal(await screen.getByText("正在准备你的工作空间…").isVisible(), true);
  await page.screenshot({ path: "work/client-startup/static-shell.png" });
  await page.unroute("**/*.js");
  await page.addInitScript(() => localStorage.setItem("lumo.onboarding.v1", "seen"));
  await page.reload();
  await page.locator(".app-shell").waitFor();
  const phases = await page.evaluate(() =>
    performance
      .getEntriesByType("measure")
      .filter((e) => e.name.startsWith("lumo:"))
      .map((e) => ({ phase: e.name, durationMs: e.duration })),
  );
  await writeFile(
    "work/client-startup/browser-report.json",
    JSON.stringify({ passed: true, phases }, null, 2),
  );
  console.log("PASS startup shell without JS; actual application recovers to workbench");
} finally {
  await browser.close();
  server.close();
}
