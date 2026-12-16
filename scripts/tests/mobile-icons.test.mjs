import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { verifyMobileIcons } from "../lib/verify-mobile-icons.mjs";

const require = createRequire(import.meta.url);
const font =
  require.resolve("@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.ttf");
const glyphs = require("@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json");

test("mobile icon health checks catch missing fonts and both Metro dependency paths resolve outside website assets", async () => {
  const nginx = await readFile(resolve("deploy/nginx.conf"), "utf8");
  const aliases = [
    ...nginx.matchAll(
      /location (\/assets\/[^\s]+\/)\s*\{\s*alias\s+(\/opt\/lumo\/current\/apps\/mobile\/dist\/assets\/[^;]+\/);\s*\}/g,
    ),
  ].map((match) => ({ prefix: match[1], target: match[2] }));
  const fontRequests = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/") {
      res.setHeader("Content-Type", "text/html");
      return res.end(
        `<style>@font-face{font-family:ionicons;src:url('${url.searchParams.get("font") || "/missing.ttf"}')}#icon{font:20px ionicons}</style><div id="icon">${String.fromCodePoint(glyphs["desktop-outline"])}</div>`,
      );
    }
    fontRequests.push(url.pathname);
    // Use the production location/alias mapping: unknown assets belong to the
    // website and cannot resolve a font in the mobile export.
    const route = aliases.find((entry) => url.pathname.startsWith(entry.prefix));
    if (
      route &&
      route.prefix === "/assets/" + route.target.split("/assets/")[1] &&
      url.pathname.endsWith("/Ionicons.ttf")
    ) {
      res.setHeader("Content-Type", "font/ttf");
      return res.end(await readFile(font));
    }
    res.writeHead(404);
    res.end("missing font");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage();
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(origin);
    await assert.rejects(verifyMobileIcons(page), /Mobile icon font failed/);
    for (const prefix of ["node_modules", "__node_modules"]) {
      const asset = `/assets/${prefix}/@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.ttf`;
      await page.goto(origin + "?font=" + encodeURIComponent(asset));
      const result = await verifyMobileIcons(page);
      assert.equal(result.faces[0].status, "loaded");
      assert(fontRequests.includes(asset));
    }
  } finally {
    await browser?.close();
    await new Promise((done) => server.close(done));
  }
});
