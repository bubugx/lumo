import assert from "node:assert/strict";
import { compileNativeScript } from "../apps/desktop/scripts/build-native-scripts.mjs";
import { createServer } from "node:http";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright";

const scripts = await Promise.all(
  ["browser-events", "browser-mirror", "browser-picker"].map(compileNativeScript),
);
const requested = [];
const server = createServer((request, response) => {
  requested.push(request.url);
  if (request.url === "/start") return response.writeHead(302, { location: "/temporary" }).end();
  if (request.url === "/temporary") return response.writeHead(307, { location: "/client" }).end();
  response.setHeader("content-type", "text/html; charset=utf-8");
  if (request.url === "/client")
    return response.end(`<!doctype html><title>Redirecting</title><script>
    document.addEventListener('DOMContentLoaded',()=>{history.replaceState({},'', '/client?state=ready');location.replace('/final');});
  </script><p>Redirecting automatically</p>`);
  response.end(
    '<!doctype html><title>Loaded final page</title><h1 id="result">Final page loaded</h1>',
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/start`;
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  const navigations = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) navigations.push(request.url());
  });
  for (const source of scripts) await page.addInitScript(source);
  await page.goto(url);
  await page.waitForURL("**/final");
  await page.locator("#result").waitFor();
  assert.equal(await page.title(), "Loaded final page");
  const state = await page.evaluate(() => {
    history.pushState({}, "", "/spa-first");
    history.replaceState({}, "", "/spa-final");
    return { url: location.href, events: window.__lumoBrowserEvents.drain() };
  });
  assert(state.url.endsWith("/spa-final"));
  assert(
    state.events.some(
      (event) => event.type === "lumo-route" && event.payload.url.endsWith("/spa-final"),
    ),
  );
  assert(
    navigations.every((value) => /^https?:/.test(value)),
    "Page notifications must never initiate a custom-scheme navigation",
  );
  const count = await page.evaluate(() => {
    for (let index = 0; index < 20; index++)
      window.__lumoBrowserEvents.report("lumo-route", { index });
    window.__lumoBrowserEvents.report("native-execute", { command: "ignored" });
    window.__lumoBrowserEvents.report("lumo-pick", { text: "x".repeat(30001) });
    return window.__lumoBrowserEvents.drain().length;
  });
  assert.equal(count, 8);
  console.log(
    "PASS Chrome: HTTP 302→307, automatic client redirect, SPA push/replace state, bounded notifications; no custom-scheme document navigation.",
  );

  if (process.platform === "darwin") {
    const output = await mkdtemp(join(tmpdir(), "lumo-browser-redirect-"));
    const swift = join(output, "verify.swift");
    const swiftSource = `
import AppKit
import WebKit
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
final class Check: NSObject, WKNavigationDelegate {
  let view: WKWebView
  var checked = false
  override init() {
    let config = WKWebViewConfiguration()
    for source in ${JSON.stringify(scripts)} {
      config.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    view = WKWebView(frame: NSRect(x: 0, y: 0, width: 960, height: 640), configuration: config)
    super.init()
    view.navigationDelegate = self
    view.load(URLRequest(url: URL(string: ${JSON.stringify(url)})!))
  }
  func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard ["http", "https"].contains(action.request.url?.scheme ?? "") else {
      print("FAIL Unexpected custom-scheme navigation: \\(action.request.url?.absoluteString ?? "nil")")
      decisionHandler(.cancel)
      exit(1)
    }
    decisionHandler(.allow)
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    guard view.url?.path == "/final", !checked else { return }
    checked = true
    view.evaluateJavaScript("history.pushState({},'', '/spa-first');history.replaceState({},'', '/spa-final');JSON.stringify({url:location.href,title:document.title,text:document.body.innerText,events:window.__lumoBrowserEvents.drain()})") { result, error in
      guard error == nil, let text = result as? String, let bytes = text.data(using: .utf8),
        let state = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
        (state["url"] as? String)?.hasSuffix("/spa-final") == true,
        state["title"] as? String == "Loaded final page",
        (state["text"] as? String)?.contains("Final page loaded") == true else {
        print("FAIL WebKit final state: \\(String(describing: result)) \\(String(describing: error))")
        exit(1)
      }
      print("PASS native macOS WKWebView: HTTP redirects + DOMContentLoaded history replacement + immediate client redirect reached final content without refresh; SPA routes stayed in the same document.")
      exit(0)
    }
  }
}
let check = Check()
DispatchQueue.main.asyncAfter(deadline: .now() + 30) { print("FAIL native WebKit redirect timed out"); exit(1) }
app.run()
`;
    await writeFile(swift, swiftSource);
    await new Promise((resolve, reject) => {
      const child = spawn("swift", [swift], { stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.on("data", (data) => process.stdout.write(data));
      child.stderr.on("data", (data) => process.stderr.write(data));
      child.on("error", reject);
      child.on("exit", (code) =>
        code === 0 ? resolve() : reject(Error(`Native WebKit check exited ${code}`)),
      );
    });
  }
  assert(requested.includes("/final"));
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
