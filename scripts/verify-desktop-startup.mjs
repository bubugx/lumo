import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { resolve, extname } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";

// Observe every DOM mutation, including frames before the first visible guide.
const root = resolve("apps/desktop/dist");
const server = createServer(async (request, response) => {
  try {
    const path = resolve(root, "." + new URL(request.url, "http://localhost").pathname);
    if (path !== root && !path.startsWith(root + "/")) throw new Error("path");
    const file = path === root ? resolve(root, "index.html") : path;
    const data = await readFile(file);
    response.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".png": "image/png",
        ".glb": "model/gltf-binary",
      }[extname(file)] || "application/octet-stream",
    );
    response.end(data);
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({
  channel: process.env.LUMO_BROWSER_CHANNEL || "chrome",
  headless: true,
});
const url = `http://127.0.0.1:${server.address().port}/`;
await mkdir(resolve("work/deploy/screenshots"), { recursive: true });
try {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    window.__startupFrames = [];
    new MutationObserver(() => {
      window.__startupFrames.push({
        shell: !!document.querySelector(".app-shell"),
        guide: !!document.querySelector(".onboarding"),
      });
    }).observe(document, { childList: true, subtree: true });
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole("button", { name: "跳过引导", exact: true }).waitFor();
  assert.equal(await page.locator(".app-shell").count(), 0);
  assert.equal(
    await page.evaluate(() => window.__startupFrames.some((frame) => frame.shell)),
    false,
  );
  await page.screenshot({ path: resolve("work/deploy/screenshots/desktop-first-start.png") });
  console.log("PASS first launch renders the guide without ever mounting the workbench");

  // Relaunch before completing or skipping: it has still been shown once.
  await page.reload();
  await page.locator(".app-shell").waitFor();
  assert.equal(await page.locator(".onboarding").count(), 0);
  assert.equal(
    await page.evaluate(() => window.__startupFrames.some((frame) => frame.guide)),
    false,
  );
  console.log("PASS relaunch after closing an unfinished guide goes directly to the workbench");

  await page.evaluate(() => window.dispatchEvent(new CustomEvent("lumo:onboarding")));
  await page.getByRole("button", { name: "跳过引导", exact: true }).click();
  await page.locator(".app-shell").waitFor();
  await page.reload();
  await page.locator(".app-shell").waitFor();
  assert.equal(await page.locator(".onboarding").count(), 0);
  console.log("PASS explicit guide replay and skip preserve the startup preference");

  const legacy = await browser.newContext();
  await legacy.addInitScript(() => localStorage.setItem("lumo.onboarding.v1", "complete"));
  const oldPage = await legacy.newPage();
  await oldPage.goto(url);
  await oldPage.locator(".app-shell").waitFor();
  assert.equal(await oldPage.locator(".onboarding").count(), 0);
  console.log("PASS legacy completed installations do not repeat onboarding");

  const embedded = await browser.newContext();
  await embedded.addInitScript(() => {
    window.isTauri = true;
    window.__nativeCalls = [];
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "browser-startup-qa" },
      },
      invoke(command) {
        window.__nativeCalls.push(command);
        return Promise.reject(`Command ${command} not allowed by ACL`);
      },
    };
  });
  const embeddedPage = await embedded.newPage();
  await embeddedPage.goto(url);
  await embeddedPage.getByRole("button", { name: "跳过引导", exact: true }).click();
  await embeddedPage.locator(".app-shell").waitFor();
  assert.deepEqual(await embeddedPage.evaluate(() => window.__nativeCalls), []);
  console.log("PASS a browser WebView with Tauri metadata starts as a browser preview");

  const native = await browser.newContext();
  await native.addInitScript(() => {
    window.isTauri = true;
    window.__nativeCalls = [];
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main" },
      },
      transformCallback: () => 1,
      async invoke(command, args) {
        window.__nativeCalls.push(command);
        if (command === "claim_onboarding") throw "Command claim_onboarding not allowed by ACL";
        if (command === "load_state_fast") return new TextEncoder().encode("null").buffer;
        if (command === "host_event_replay")
          return { events: [], nextCursor: args.cursor, hasMore: false };
        if (command === "detect_agents") return [];
        if (command === "library_directory") return "";
        return null;
      },
    };
  });
  const nativePage = await native.newPage();
  await nativePage.goto(url);
  await nativePage.waitForFunction(() => performance.getEntriesByName("lumo:load_state").length);
  const nativeCalls = await nativePage.evaluate(() => window.__nativeCalls);
  assert(nativeCalls.includes("claim_onboarding"));
  assert(nativeCalls.includes("load_state_fast"));
  assert.equal(await nativePage.getByText("暂时无法启动 Lumo").count(), 0);
  console.log("PASS the native workbench loads its snapshot after an onboarding failure");
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
