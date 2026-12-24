import { clientDownloadURL } from "@lumo/protocol/client-download";
import { chromium } from "playwright";
import WebSocket from "ws";
import { randomBytes, createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { encryptPacket, decryptPacket, encode64 } from "@lumo/protocol";
import {
  deploymentEnvironment,
  deploymentOrigin,
  deploymentAdmin,
  verificationBrowserOptions,
} from "./deployment-environment.mjs";
import { pluginPackages, preparedPluginPackages } from "./plugin-packages.mjs";
import { verifyMobileIcons, verifyMobileLumoAvatar } from "./lib/verify-mobile-icons.mjs";
const environment = deploymentEnvironment();
const admin = deploymentAdmin(environment);
const { values } = parseArgs({
  options: {
    "defer-plugin-registration": { type: "boolean", default: false },
    "prepared-directory": { type: "string" },
  },
});
const origin = deploymentOrigin(environment);
// SSH transport verifies deployed code while the cloud firewall is being opened.
// A tunnel pass does not prove public connectivity or TLS certificate validity.
const transport = environment.LUMO_VERIFY_TRANSPORT || origin;
const report = {
  origin,
  transport,
  mode: transport === origin ? "public" : "ssh-tunnel",
  checks: [],
};
report.pluginRegistrationPending = values["defer-plugin-registration"];
if (values["prepared-directory"]) report.preparedPluginDirectory = values["prepared-directory"];
const check = (ok, name) => {
  if (!ok) throw new Error(name);
  report.checks.push(name);
  console.log(`PASS ${name}`);
};
const request = (path, options = {}) =>
  fetch(transport + path, {
    ...options,
    headers: { origin, "x-lumo-client": "web", ...options.headers },
  });
let pairing, desktop, mobile, browser;
try {
  check((await (await request("/health")).json()).ok === true, "API health");
  const login = await request("/v1/auth/admin/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: admin, password: environment.LUMO_ADMIN_PASSWORD }),
  });
  check(login.status === 200, "Administrator login");
  const cookie = login.headers.get("set-cookie");
  check(/HttpOnly/i.test(cookie) && /Secure/i.test(cookie), "Secure administrator cookie");
  const analytics = await request("/v1/admin/analytics", {
    headers: { cookie: cookie.split(";")[0] },
  });
  check(analytics.status === 200, "Authenticated administrator API");
  check(
    (await request("/v1/admin/analytics")).status === 401,
    "Administrator API rejects anonymous requests",
  );
  const catalog = (await (await request("/v1/plugins")).json()).plugins;
  const expectedPlugins = values["defer-plugin-registration"]
    ? catalog.map((p) => ({
        manifest: { id: p.id },
        package: { name: p.packageName, version: p.version },
      }))
    : values["prepared-directory"]
      ? await preparedPluginPackages(values["prepared-directory"])
      : await pluginPackages();
  for (const expected of expectedPlugins) {
    const entry = catalog.find((p) => p.id === expected.manifest.id);
    check(
      entry?.official === true &&
        entry.packageName === expected.package.name &&
        entry.version === expected.package.version,
      `${expected.manifest.id} current version registered`,
    );
    check(
      new URL(entry.tarball).origin === "https://registry.npmjs.org",
      `${entry.id} hosted on npm`,
    );
    const metadata = await (
      await fetch(
        `https://registry.npmjs.org/${encodeURIComponent(entry.packageName)}/${entry.version}`,
        { signal: AbortSignal.timeout(30000) },
      )
    ).json();
    check(
      metadata.dist?.tarball === entry.tarball && metadata.dist?.integrity === entry.integrity,
      `${entry.id} npm metadata matches catalog`,
    );
    const response = await fetch(entry.tarball, {
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    check(response.ok, `${entry.id} package downloadable`);
    const bytes = Buffer.from(await response.arrayBuffer());
    check(
      "sha512-" + createHash("sha512").update(bytes).digest("base64") === entry.integrity,
      `${entry.id} package SHA-512 verified`,
    );
  }
  check(
    (await request("/downloads/not-a-real-package.apk")).status === 404,
    "Missing download returns 404",
  );
  const manifestResponse = await request("/downloads/latest.json");
  check(manifestResponse.ok, "Download manifest available");
  const manifest = await manifestResponse.json();
  report.downloadChecksSkipped = environment.LUMO_VERIFY_SKIP_DOWNLOADS === "1";
  for (const artifact of report.downloadChecksSkipped ? [] : manifest.artifacts) {
    const download = clientDownloadURL(artifact);
    check(Boolean(download), `${artifact.platform} valid download URL`);
    const response = download.startsWith("/")
      ? await request(download)
      : await fetch(download, { signal: AbortSignal.timeout(120000) });
    check(response.ok, `${artifact.platform} download available`);
    const bytes = Buffer.from(await response.arrayBuffer());
    check(
      bytes.length === artifact.bytes &&
        createHash("sha256").update(bytes).digest("hex") === artifact.sha256,
      `${artifact.platform} download size and SHA-256`,
    );
  }
  pairing = await (await request("/v1/pairings", { method: "POST" })).json();
  check(Boolean(pairing.room), "Pairing creation");
  const waitMessage = (socket, predicate) =>
    new Promise((done, reject) => {
      const timer = setTimeout(() => {
        socket.off("message", receive);
        reject(new Error("relay timeout"));
      }, 15000);
      const receive = (data) => {
        const message = JSON.parse(data.toString());
        if (predicate(message)) {
          clearTimeout(timer);
          socket.off("message", receive);
          done(message);
        }
      };
      socket.on("message", receive);
    });
  async function connect(role, token) {
    const socket = new WebSocket(transport.replace(/^http/, "ws") + "/v1/relay");
    await new Promise((done, reject) => {
      socket.once("open", done);
      socket.once("error", reject);
    });
    const ready = waitMessage(socket, (m) => m.type === "ready");
    socket.send(JSON.stringify({ type: "auth", room: pairing.room, role, token }));
    await ready;
    return socket;
  }
  desktop = await connect("desktop", pairing.desktopToken);
  mobile = await connect("mobile", pairing.mobileToken);
  const key = encode64(randomBytes(32));
  const value = { type: "request", id: "deployment-smoke", method: "snapshot" };
  const received = waitMessage(desktop, (m) => m.type === "packet");
  mobile.send(
    JSON.stringify({
      type: "packet",
      payload: encryptPacket(key, pairing.room, value, (n) => randomBytes(n)),
    }),
  );
  check(
    JSON.stringify(decryptPacket(key, pairing.room, (await received).payload)) ===
      JSON.stringify(value),
    "Encrypted WebSocket relay through Nginx",
  );
  browser = await chromium.launch(verificationBrowserOptions(environment));
  const context = await browser.newContext();
  await context.addInitScript(() => localStorage.setItem("lumo.telemetry", "false"));
  if (transport !== origin)
    await context.route(origin + "/**", async (route) => {
      const response = await route.fetch({
        url: route.request().url().replace(origin, transport),
        headers: { ...route.request().headers(), host: new URL(origin).host },
      });
      await route.fulfill({ response });
    });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(120000);
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error("Browser runtime error at", page.url(), error.stack || error.message);
  });
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "管理中心", exact: true }).waitFor();
  check(
    (await page.getByRole("link", { name: "管理中心", exact: true }).count()) === 1,
    "Website management entry",
  );
  await page.getByRole("button", { name: "更多 Agent", exact: true }).click();
  await page.locator("#lh-more").getByText("Kiro CLI", { exact: true }).waitFor();
  check(
    await page.locator("#lh-more").getByText("Kiro CLI", { exact: true }).isVisible(),
    "Website lists supported Kiro CLI",
  );
  await page.locator(".lumo-scene[data-ready], .lumo-scene[data-fallback]").waitFor();
  check(
    (await request("/mascot/lumo.glb", { method: "HEAD" })).ok,
    "Website mascot asset deployed",
  );
  await page.goto(origin + "/admin/", { waitUntil: "domcontentloaded" });
  await page.getByLabel("管理员账号").fill(admin);
  await page.locator('input[name="password"]').fill(environment.LUMO_ADMIN_PASSWORD);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("button", { name: /退出登录/ }).waitFor();
  check(true, "Administrator browser login");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /退出登录/ }).waitFor();
  check(true, "Administrator session survives reload");
  await page.goto(origin + "/download", { waitUntil: "domcontentloaded" });
  await page.locator(".download-mobile-entry img").waitFor();
  check(true, "Download page QR code");
  check(
    (await page.getByRole("button", { name: "Linux", exact: true }).count()) === 0,
    "Linux download option hidden",
  );
  await page.getByRole("button", { name: "Windows", exact: true }).click();
  check(
    (await page.getByRole("button", { name: "ARM64", exact: true }).count()) === 0,
    "Windows ARM64 option hidden",
  );
  await page.goto(origin + "/download?platform=ios", { waitUntil: "domcontentloaded" });
  await page.locator('.download-mobile-entry img[alt="扫码打开 iOS 网页版"]').waitFor();
  check(
    (await page.locator("a.download-action").getAttribute("href")) === "/mobile/",
    "iOS opens usable mobile web",
  );
  check(
    (await page.locator("a.download-action").getAttribute("download")) === null,
    "iOS web entry does not download a fake package",
  );
  check(
    (await page.locator(".download-unavailable").count()) === 0 &&
      (await page.locator(".download-installation").innerText()).includes("添加到主屏幕"),
    "iOS shows Safari home screen and pairing instructions",
  );
  await mkdir(resolve("work/deploy/screenshots"), { recursive: true });
  await page.screenshot({
    path: resolve("work/deploy/screenshots/downloads-ios.png"),
    fullPage: true,
  });
  await page.locator("a.download-action").click();
  await page.getByRole("button", { name: "连接电脑", exact: true }).first().waitFor();
  check(new URL(page.url()).pathname === "/mobile/", "iOS entry navigates to mobile application");
  await page.goto(origin + "/plugins", { waitUntil: "domcontentloaded" });
  if (environment.VITE_LUMO_PUBLIC_MARKETPLACE === "true") {
    for (const id of ["lumo.knowledge-studio", "lumo.agentplay"]) {
      const plugin = catalog.find((p) => p.id === id);
      const npmLink = page
        .locator(`a[href="https://www.npmjs.com/package/${plugin.packageName}"]`)
        .first();
      await npmLink.waitFor();
      check((await npmLink.innerText()).includes("npm"), `${id} links to its public npm page`);
    }
  } else {
    await page.waitForURL(new URL("/", origin).href);
    await page.locator(".lh-hero h1").waitFor();
    check((await page.locator('a[href="/plugins"]').count()) === 0, "Public marketplace closed");
  }
  await page.goto(origin + "/download", { waitUntil: "domcontentloaded" });
  await page.locator("a.download-action").waitFor();
  await mkdir(resolve("work/deploy/screenshots"), { recursive: true });
  await page.screenshot({ path: resolve("work/deploy/screenshots/downloads.png"), fullPage: true });
  for (const artifact of manifest.artifacts) {
    await page.goto(origin + "/download?platform=" + encodeURIComponent(artifact.platform), {
      waitUntil: "domcontentloaded",
    });
    await page.locator("a.download-action").waitFor();
    check(
      (await page.locator("a.download-action").getAttribute("href")) ===
        clientDownloadURL(artifact),
      `${artifact.platform} browser download entry`,
    );
    if (["android", "ios"].includes(artifact.platform)) {
      await page.locator('.download-mobile-entry img[alt^="扫码下载"]').waitFor();
      check(true, `${artifact.platform} package QR code`);
      await page.screenshot({
        path: resolve(`work/deploy/screenshots/downloads-${artifact.platform}.png`),
        fullPage: true,
      });
    }
  }
  await page.goto(origin + "/mobile/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "连接电脑", exact: true }).first().waitFor();
  check(
    (await page.locator("body").innerText()).includes("同步项目和会话"),
    "Mobile web application renders",
  );
  report.mobileIcons = await verifyMobileIcons(page);
  check(true, "Mobile icon font and private-use glyph load through Nginx");
  report.mobileLumoAvatar = await verifyMobileLumoAvatar(page);
  check(true, "Mobile Lumo tab avatar loads through Nginx");
  check(errors.length === 0, "No browser runtime errors");
  report.artifacts = manifest.artifacts.map((a) => a.platform);
  report.checkedAt = new Date().toISOString();
  await writeFile(
    resolve(environment.LUMO_VERIFY_REPORT || "work/deploy/verification.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  desktop?.close();
  mobile?.close();
  if (pairing?.room)
    await request(`/v1/pairings/${pairing.room}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${pairing.desktopToken}` },
    });
  await browser?.close();
}
