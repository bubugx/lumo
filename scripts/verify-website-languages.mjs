import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";

// Start Vite with VITE_LUMO_PUBLIC_PLATFORM_FEATURES, VITE_LUMO_PUBLIC_MARKETPLACE,
// and VITE_LUMO_PUBLIC_SPONSOR_LINK set to true to exercise every website route.
const origin = process.env.LUMO_WEB_TEST_ORIGIN ?? "http://127.0.0.1:1450";
const screenshotDir = process.env.LUMO_WEB_TEST_SCREENSHOTS;
const useWebKit = process.env.LUMO_WEB_TEST_WEBKIT === "1";
const engines = process.env.LUMO_QA_PLAYWRIGHT
  ? await import(pathToFileURL(resolve(process.env.LUMO_QA_PLAYWRIGHT)).href)
  : { chromium, webkit };
const browser = await (useWebKit
  ? engines.webkit.launch()
  : engines.chromium.launch({ channel: "chrome" }));
const pages = [
  { path: "/", name: "home", en: "One idea. Endless possibilities.", zh: "一个想法，无限可能。" },
  { path: "/download", name: "download", en: "Lumo for macOS", zh: "Lumo for macOS" },
  { path: "/connect", name: "connect", en: "Lumo for Android", zh: "Lumo for Android" },
  { path: "/docs/guide", name: "guide", en: "Lumo user guide", zh: "Lumo 使用指南" },
  {
    path: "/docs/plugins",
    name: "developer-guide",
    en: "Lumo plugin developer guide",
    zh: "Lumo 插件开发指南",
  },
  { path: "/plugins", name: "marketplace", en: "Make Lumo your own.", zh: "扩展你的可能。" },
  {
    path: "/sponsors",
    name: "sponsors",
    en: "Thank you for supporting Lumo",
    zh: "感谢你支持 Lumo",
  },
  { path: "/console", name: "publisher", en: "Welcome back", zh: "欢迎回来" },
  { path: "/unknown-test-page", name: "not-found", en: "Page not found.", zh: "页面不存在。" },
];
const artifacts = [
  ["mac-arm64", "Lumo-arm64.dmg"],
  ["mac-x64", "Lumo-x64.zip"],
  ["windows-x64", "Lumo-x64.exe"],
  ["android", "Lumo-arm64.apk"],
].map(([platform, filename]) => ({
  platform,
  url: `/downloads/${filename}`,
  version: "1.0.0",
  bytes: 30 * 1048576,
  preview: true,
  sha256: "a".repeat(64),
}));
const samplePlugin = {
  id: "test.plugin",
  manifest: { name: "Example plugin", description: "An example plugin with an accessible title." },
  version: "1.0.0",
  packageName: "@example/lumo-plugin",
  author: "Example author",
  releaseStatus: "published",
  submittedAt: "2026-12-26T02:30:00Z",
  official: false,
};
const officialPlugin = {
  ...samplePlugin,
  id: "lumo.knowledge-studio",
  packageName: "@lumo-app/knowledge-studio",
  official: true,
  manifest: {
    name: "知识空间",
    description:
      "把文档、网页和想法连接起来。导入知识、混合检索、追溯来源，并整理成可交给 Agent 的笔记。",
  },
};

await mkdir(screenshotDir ?? "work", { recursive: true });
const errors = [];
async function context(locale) {
  const session = await browser.newContext({ locale, reducedMotion: "reduce" });
  await session.route("**/downloads/latest.json", (route) =>
    route.fulfill({ json: { artifacts } }),
  );
  await session.route("**/v1/plugins", (route) =>
    route.fulfill({ json: { plugins: [samplePlugin, officialPlugin] } }),
  );
  await session.route("**/v1/sponsors", (route) =>
    route.fulfill({
      json: {
        sponsors: [
          {
            id: 1,
            name: "Example sponsor",
            description: "Supports the Lumo project.",
            url: "https://example.com",
            imageUrl: "",
          },
        ],
        supporters: [{ id: 2, name: "Example supporter", description: "", url: "", imageUrl: "" }],
      },
    }),
  );
  await session.route("**/v1/auth/me", (route) =>
    route.fulfill({
      status: 401,
      json: { error: "请先登录插件管理账户" },
    }),
  );
  await session.route("**/v1/auth/login", (route) =>
    route.fulfill({
      status: 401,
      json: { error: "邮箱或密码不正确" },
    }),
  );
  const page = await session.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  return { session, page };
}

async function waitForLanguage(page, locale) {
  await page.waitForFunction((value) => document.documentElement.lang === value, locale);
}

async function assertFits(page, context) {
  const result = await page.evaluate(() => {
    const interesting = document.querySelectorAll(
      ".site-header :is(a, label, button), main :is(button, h1, h2, input, select), footer a",
    );
    return {
      overflow: document.documentElement.scrollWidth - innerWidth,
      clipped: [...interesting]
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1);
        })
        .map((el) => el.textContent.trim() || el.getAttribute("aria-label")),
    };
  });
  assert.ok(result.overflow <= 1, `${context} width overflow: ${result.overflow}px`);
  assert.deepEqual(result.clipped, [], `${context} clipped controls or headings`);
}

async function visit(page, item, locale) {
  await page.goto(origin + item.path);
  const expected = item[locale === "en" ? "en" : "zh"];
  const element =
    item.name === "not-found" ? page.locator(".empty") : page.locator("main :is(h1, h2)").first();
  await element.waitFor();
  assert.equal(
    (await element.innerText()).replace(/\s+/g, " ").trim().replace("， ", "，"),
    item.name === "not-found"
      ? `${expected} ${locale === "en" ? "Back to home" : "返回首页"}`
      : expected,
  );
  await waitForLanguage(page, locale);
  assert.equal(Boolean(await page.title()), true);
  assert.equal(
    (await page.locator('meta[name="description"]').getAttribute("content")) !== "",
    true,
  );
}

async function inspectEnglish(page, name) {
  const untranslated = await page.evaluate(() => {
    const surfaces = document.querySelectorAll("main, .site-header, .site-footer");
    const texts = [];
    for (const surface of surfaces) {
      const walk = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        if (!node.parentElement.closest('[lang="zh-CN"], script, style'))
          texts.push(node.textContent);
      }
      for (const element of surface.querySelectorAll(
        "[aria-label], [title], [alt], [placeholder]",
      )) {
        if (!element.closest('[lang="zh-CN"]')) {
          for (const attr of ["aria-label", "title", "alt", "placeholder"])
            texts.push(element.getAttribute(attr));
        }
      }
    }
    return texts.filter((value) => /\p{Script=Han}/u.test(value ?? ""));
  });
  assert.deepEqual(untranslated, [], `${name} contains untranslated product UI text`);
}

try {
  const { session, page } = await context("fr-FR");
  for (const item of pages) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await visit(page, item, "en");
    await inspectEnglish(page, item.name);

    for (const width of [320, 390, 800, 801, 900, 1024, 1081, 1241, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      await assertFits(page, `${item.name} English at ${width}px`);
      if (screenshotDir && [390, 1440].includes(width)) {
        if (item.name === "home") {
          await page.locator('main img[src^="/screenshots/"]').evaluateAll(async (images) => {
            await Promise.all(
              images.map(async (image) => {
                image.loading = "eager";
                await image.decode();
              }),
            );
          });
        }
        await page.screenshot({
          path: join(screenshotDir, `web-en-${item.name}-${width}.png`),
          fullPage: item.name === "home",
        });
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/connect`);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Developer docs" })
    .waitFor();
  await assertFits(page, "open narrow navigation");
  assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), "Marketplace");
  await page.keyboard.press("Escape");
  assert.equal(
    await page.getByRole("button", { name: "Open navigation" }).getAttribute("aria-expanded"),
    "false",
  );
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute("aria-label")),
    "Open navigation",
  );
  await page.getByRole("button", { name: "iOS" }).click();
  await page.getByRole("link", { name: "Open the iOS web app", exact: true }).waitFor();
  await page.locator('img[alt="QR code for the iOS web app"]').waitFor();
  await page.getByRole("combobox", { name: "Website language" }).selectOption("zh-CN");
  await waitForLanguage(page, "zh-CN");
  await page.getByRole("link", { name: "打开 iOS 网页版", exact: true }).waitFor();
  assert.match(await page.title(), /移动连接/);
  await page.reload();
  await waitForLanguage(page, "zh-CN");
  assert.equal(await page.getByRole("combobox", { name: "网站语言" }).inputValue(), "zh-CN");
  await page.getByRole("combobox", { name: "网站语言" }).selectOption("system");
  await waitForLanguage(page, "en");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["zh-HK"] });
    window.dispatchEvent(new Event("languagechange"));
  });
  await waitForLanguage(page, "zh-CN");
  await page.getByRole("combobox", { name: "网站语言" }).selectOption("en");
  await page.evaluate(() => window.dispatchEvent(new Event("languagechange")));
  await waitForLanguage(page, "en");

  await page.goto(`${origin}/docs/plugins`);
  const table = page.getByRole("group", { name: "Horizontally scrollable table" }).first();
  await table.waitFor();
  assert.ok(await table.evaluate((el) => el.scrollWidth > el.clientWidth));
  await table.focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() => document.activeElement?.scrollLeft > 0);
  await assertFits(page, "narrow developer guide tables");

  await page.goto(`${origin}/download?platform=mac-x64`);
  await page.getByRole("link", { name: "Download for macOS · Intel chip" }).waitFor();
  await page.getByRole("button", { name: "Windows" }).click();
  await page.getByRole("link", { name: "Download for Windows · x64" }).waitFor();
  await page.getByRole("button", { name: "Android" }).click();
  await page.getByRole("link", { name: "Download for Android" }).waitFor();
  await page.route("**/downloads/latest.json", (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await page.getByText("Download information couldn’t be loaded.", { exact: false }).waitFor();

  await page.goto(`${origin}/plugins`);
  await page.getByText("Example plugin", { exact: true }).waitFor();
  await page.getByRole("heading", { name: "Knowledge Space" }).waitFor();
  await page.getByRole("searchbox", { name: "Search plugins" }).fill("unmatched");
  await page.getByText("No matching plugins").waitFor();
  await page.route("**/v1/plugins", (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await page
    .getByRole("alert")
    .getByText("Plugins couldn’t be loaded.", { exact: false })
    .waitFor();

  await page.goto(`${origin}/sponsors`);
  await page.getByRole("link", { name: "Visit the Example sponsor website" }).waitFor();
  await page.route("**/v1/sponsors", (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await page
    .getByRole("alert")
    .getByText("The sponsor list couldn’t be loaded.", { exact: false })
    .waitFor();
  await page.unroute("**/v1/sponsors");
  await page.route("**/v1/sponsors", (route) =>
    route.fulfill({ json: { sponsors: [], supporters: [] } }),
  );
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByText("No public sponsors yet.").waitFor();

  await page.goto(`${origin}/console`);
  await page.getByLabel("Email", { exact: true }).fill("someone@example.com");
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("alert").getByText("The email address or password is incorrect.").waitFor();
  await page.getByRole("combobox", { name: "Website language" }).selectOption("zh-CN");
  await page.getByRole("alert").getByText("邮箱或密码不正确").waitFor();
  assert.equal(await page.getByLabel("邮箱", { exact: true }).inputValue(), "someone@example.com");
  await page.getByRole("combobox", { name: "网站语言" }).selectOption("en");
  await page.getByRole("button", { name: "Create a publisher account" }).click();
  await page.getByLabel("Confirm password").waitFor();
  await inspectEnglish(page, "publisher registration");
  await assertFits(page, "publisher registration");
  await page.route("**/v1/auth/me", (route) =>
    route.fulfill({
      json: { user: { id: "fixture-publisher", name: "Example publisher", role: "publisher" } },
    }),
  );
  await page.route("**/v1/publisher/plugins", (route) =>
    route.fulfill({ json: { plugins: [samplePlugin] } }),
  );
  await page.reload();
  await page.getByRole("heading", { name: "My plugins" }).waitFor();
  await page.getByRole("heading", { name: "Example plugin" }).waitFor();
  await assertFits(page, "publisher plugins");
  await page.getByRole("button", { name: "Submit a new version" }).click();
  await page.getByRole("dialog", { name: "Submit a new version" }).waitFor();
  await page.getByLabel("Exact version", { exact: false }).fill("1.0.1");
  await page.getByRole("button", { name: "Close dialog" }).click();
  await session.close();

  const { session: chinese, page: chinesePage } = await context("zh-Hant-TW");
  for (const item of pages) {
    await chinesePage.setViewportSize({ width: 390, height: 844 });
    await visit(chinesePage, item, "zh-CN");
    await assertFits(chinesePage, `${item.name} Chinese at 390px`);
    if (screenshotDir) {
      await chinesePage.screenshot({ path: join(screenshotDir, `web-zh-${item.name}-390.png`) });
    }
  }
  await chinesePage.goto(`${origin}/docs/guide#section-0`);
  await chinesePage.getByRole("heading", { name: "安装与连接 Agent", exact: true }).waitFor();
  await chinesePage.getByRole("combobox", { name: "网站语言" }).selectOption("en");
  await chinesePage
    .getByRole("heading", { name: "Install and connect agents", exact: true })
    .waitFor();
  assert.equal(new URL(chinesePage.url()).hash, "#section-0");
  await chinese.close();
  assert.deepEqual(errors, [], "browser page errors");
  console.log(
    `PASS ${useWebKit ? "WebKit" : "Chromium"}: ${pages.length} website routes, 9 English widths, Chinese locale, preference lifecycle, download variants, and API states`,
  );
} finally {
  await browser.close();
}
