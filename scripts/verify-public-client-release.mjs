import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import {
  deploymentEnvironment,
  deploymentOrigin,
  verificationBrowserOptions,
} from "./deployment-environment.mjs";
const env = deploymentEnvironment(),
  origin = deploymentOrigin(env);
import { clientDownloadURL } from "@lumo/protocol/client-download";
import { resolve } from "node:path";
const staged = JSON.parse(
  await readFile(
    resolve(env.LUMO_CLIENT_OUTPUT || "apps/web/public/downloads", "updates.json"),
    "utf8",
  ),
);
const resume = process.argv.includes("--resume");
const report = resume
  ? JSON.parse(await readFile("work/deploy/public-client-release-result.json", "utf8"))
  : { origin, version: staged.version, checkedAt: new Date().toISOString(), checks: [] };
assert.equal(report.origin, origin);
assert.equal(report.version, staged.version);
if (resume)
  assert.ok(report.checks.includes("Current version has no redundant update: darwin-aarch64"));
const check = (ok, label) => {
  assert.ok(ok, label);
  report.checks.push(label);
  console.log("PASS " + label);
};
const request = (path) => fetch(new URL(path, origin), { signal: AbortSignal.timeout(120000) });
if (!resume) {
  check((await (await request("/health")).json()).ok === true, "Public HTTPS API health");
  check(
    (await request("/v1/admin/analytics")).status === 401,
    "Administrator API rejects anonymous requests",
  );
  check(
    (await request("/downloads/missing-package.zip")).status === 404,
    "Missing download returns 404",
  );
  const manifest = await (await request("/downloads/latest.json")).json();
  for (const a of manifest.artifacts) {
    const download = clientDownloadURL(a);
    check(Boolean(download), `Valid link: ${a.platform}`);
    const response = await request(download);
    check(response.ok, `Download available: ${a.platform} ${a.version}`);
    const data = Buffer.from(await response.arrayBuffer());
    check(
      data.length === a.bytes && createHash("sha256").update(data).digest("hex") === a.sha256,
      `Download bytes and SHA-256: ${a.platform}`,
    );
  }
  for (const a of staged.artifacts) {
    const response = await request(a.url);
    check(response.ok, "Signed update available: " + a.target);
    const data = Buffer.from(await response.arrayBuffer());
    check(
      data.length === a.bytes && createHash("sha256").update(data).digest("hex") === a.sha256,
      "Signed update bytes and SHA-256: " + a.target,
    );
    const [os, arch] = a.target.split("-");
    const old = await request(`/v1/client-updates/${os}/${arch}/0.1.38`);
    check(old.status === 200, "0.1.38 detects update: " + a.target);
    const feed = await old.json();
    check(
      feed.version === staged.version &&
        feed.signature === a.signature &&
        feed.url === new URL(a.url, origin).href,
      "Update feed matches signed release: " + a.target,
    );
    check(
      (await request(`/v1/client-updates/${os}/${arch}/${staged.version}`)).status === 204,
      "Current version has no redundant update: " + a.target,
    );
  }
}
await writeFile("work/deploy/public-client-release-result.json", JSON.stringify(report, null, 2));
const browser = await chromium.launch(verificationBrowserOptions(env));
try {
  const page = await browser.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem("lumo.telemetry", "false"));
  await mkdir("work/deploy/screenshots", { recursive: true });
  for (const [path, label] of [
    ["/", "Website"],
    ["/admin/", "Administration"],
    ["/mobile/", "Mobile"],
  ]) {
    const response = await page.goto(origin + path, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    if (path === "/admin/") await page.locator('input[name="password"]').waitFor();
    else if (path === "/mobile/")
      await page.getByRole("button", { name: "连接电脑", exact: true }).first().waitFor();
    else await page.getByRole("link", { name: "管理中心", exact: true }).waitFor();
    check(
      response.ok() && (await page.locator("body").innerText()).trim().length > 10,
      label + " renders public page",
    );
    await page.screenshot({
      path: `work/deploy/screenshots/release-${staged.version}-${label.toLowerCase()}.png`,
      fullPage: true,
    });
  }
  check(errors.length === 0, "Public pages have no JavaScript runtime errors");
} finally {
  await browser.close();
}
report.passed = true;
await writeFile("work/deploy/public-client-release-result.json", JSON.stringify(report, null, 2));
