import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { verifyMobileIcons, verifyMobileLumoAvatar } from "../lib/verify-mobile-icons.mjs";

const require = createRequire(import.meta.url);
const font =
  require.resolve("@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.ttf");
const glyphs = require("@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json");

test("mobile icon health checks catch missing fonts and images and verify Metro asset routes", async () => {
  const nginx = await readFile(resolve("deploy/nginx.conf"), "utf8");
  const aliases = [
    ...nginx.matchAll(
      /location (\/assets\/[^\s]+\/)\s*\{\s*alias\s+(\/opt\/lumo\/current\/apps\/mobile\/dist\/assets\/[^;]+\/);\s*\}/g,
    ),
  ].map((match) => ({ prefix: match[1], target: match[2] }));
  assert.deepEqual(
    aliases.find(({ prefix }) => prefix === "/assets/_desktop/public/agent-logos/"),
    {
      prefix: "/assets/_desktop/public/agent-logos/",
      target: "/opt/lumo/current/apps/mobile/dist/assets/_desktop/public/agent-logos/",
    },
  );
  const assetRequests = [];
  const avatar = await readFile(resolve("apps/mobile/assets/lumo.png"));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/") {
      res.setHeader("Content-Type", "text/html");
      return res.end(
        `<style>@font-face{font-family:ionicons;src:url('${url.searchParams.get("font") || "/missing.ttf"}')}#icon{font:20px ionicons}</style><div id="icon">${String.fromCodePoint(glyphs["desktop-outline"])}</div><div data-testid="mobile-lumo-tab-avatar"><img src="${url.searchParams.get("avatar") || "/missing.png"}"></div>`,
      );
    }
    assetRequests.push(url.pathname);
    // Use the production location/alias mapping: unknown assets belong to the
    // website and cannot resolve a font in the mobile export.
    const route = aliases.find((entry) => url.pathname.startsWith(entry.prefix));
    if (route && route.prefix === "/assets/" + route.target.split("/assets/")[1]) {
      if (url.pathname.endsWith("/Ionicons.ttf")) {
        res.setHeader("Content-Type", "font/ttf");
        return res.end(await readFile(font));
      }
      if (url.pathname === "/assets/assets/lumo.png") {
        res.setHeader("Content-Type", "image/png");
        return res.end(avatar);
      }
    }
    res.writeHead(404);
    res.end("missing asset");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage();
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(origin);
    await assert.rejects(verifyMobileIcons(page), /Mobile icon font failed/);
    await assert.rejects(verifyMobileLumoAvatar(page), /Mobile Lumo avatar failed to load/);
    for (const prefix of ["node_modules", "__node_modules"]) {
      const asset = `/assets/${prefix}/@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.ttf`;
      const query = new URLSearchParams({ font: asset, avatar: "/assets/assets/lumo.png" });
      await page.goto(origin + "?" + query);
      const result = await verifyMobileIcons(page);
      assert.equal(result.faces[0].status, "loaded");
      assert(assetRequests.includes(asset));
      assert.equal((await verifyMobileLumoAvatar(page)).path, "/assets/assets/lumo.png");
    }
  } finally {
    await browser?.close();
    await new Promise((done) => server.close(done));
  }
});
