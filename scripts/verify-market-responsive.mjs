import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];
const origin = process.env.LUMO_WEB_URL || "http://127.0.0.1:1430";
const output = resolve(process.env.LUMO_WEB_QA_OUTPUT || "work/deploy");
const platformFeatures = process.argv.includes("--platform-features");
const marketplace =
  process.argv.includes("--marketplace") || process.env.VITE_LUMO_PUBLIC_MARKETPLACE === "true";
await mkdir(join(output, "screenshots"), { recursive: true });
try {
  const page = await browser.newPage();
  const generalPlugin = {
    id: "lumo.knowledge-studio",
    official: true,
    author: "管理员",
    version: "0.1.3",
    packageName: "@lumo-app/knowledge-studio",
    manifest: {
      name: "知识空间",
      description:
        "把文档、网页和想法连接起来。导入知识、混合检索、追溯来源，并整理成可交给 Agent 的笔记。",
    },
  };
  await page.route("**/v1/plugins**", (route) =>
    route.fulfill({
      json: {
        plugins: [
          generalPlugin,
          {
            ...generalPlugin,
            id: "lumo.team-console",
            packageName: "@lumo-app/team-console",
            manifest: { name: "协作控制台" },
          },
        ],
      },
    }),
  );
  for (const width of [320, 393, 430, 600, 768, 1280]) {
    await page.setViewportSize({ width, height: 852 });
    await page.goto(origin + "/plugins");
    if (!marketplace) {
      await page.waitForURL(origin + "/");
      await page.locator(".lh-hero h1").waitFor();
      assert.equal(await page.locator('a[href="/plugins"]').count(), 0);
      results.push({ width, redirected: true });
      continue;
    }
    const search = page.getByRole("searchbox", { name: "搜索插件" });
    await page.getByRole("heading", { name: "知识空间", exact: true }).waitFor();
    assert.equal(
      await page.getByRole("heading", { name: "协作控制台", exact: true }).count(),
      Number(platformFeatures),
    );
    await search.fill("  KNOWLEDGE-STUDIO  ");
    await page.locator(".market-card").waitFor();
    const metrics = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        cards: r(".market-cards").width,
        card: r(".market-card").width,
        meta: r(".market-card-meta").width,
        columns: getComputedStyle(
          document.querySelector(".market-cards"),
        ).gridTemplateColumns.split(" ").length,
        input: r(".market-toolbar input").width,
      };
    });
    assert.equal(metrics.overflow, false, `horizontal overflow at ${width}`);
    if (width <= 680) {
      assert.equal(metrics.columns, 1);
      assert.ok(metrics.card >= width - 42);
      assert.ok(metrics.input > 80);
    }
    const card = await page.locator(".market-card").boundingBox(),
      badge = await page.locator(".market-card-header .pill").boundingBox(),
      icon = await page.locator(".plugin-tile").boundingBox();
    const padding = await page
      .locator(".market-card")
      .evaluate((el) => parseFloat(getComputedStyle(el).paddingRight));
    assert.ok(
      Math.abs(badge.x + badge.width - (card.x + card.width - padding - 1)) < 2,
      `badge is not at right edge at ${width}`,
    );
    assert.ok(Math.abs(badge.y - icon.y) < 2, `badge is not top-aligned at ${width}`);
    assert.ok(icon.x + icon.width < badge.x, `badge overlaps icon at ${width}`);
    const text = await page.locator(".market-card-meta span").boundingBox(),
      link = await page.locator(".market-card-meta a").boundingBox();
    assert.ok(text.x + text.width <= link.x + 1 || text.y + text.height <= link.y + 1);
    await page.locator("summary").click();
    assert.ok(await page.getByText("@lumo-app/knowledge-studio", { exact: true }).isVisible());
    await page.screenshot({
      path: join(output, "screenshots", `market-${width}.png`),
      fullPage: true,
    });
    await search.fill("没有这个插件");
    await page.getByText("没有匹配的插件", { exact: true }).waitFor();
    await search.fill("");
    assert.equal(await page.locator(".market-card").count(), platformFeatures ? 2 : 1);
    assert.equal(
      await page.getByRole("link", { name: "发布插件", exact: true }).count(),
      Number(platformFeatures),
    );
    results.push({ width, ...metrics });
  }
  for (const path of ["/", "/download", "/connect", "/plugins", "/docs/guide"]) {
    await page.goto(origin + path);
    const footer = page.locator("footer.site-footer");
    await footer.getByRole("link", { name: "蜀ICP备2026068073号-1", exact: true }).waitFor();
    assert.equal(await footer.count(), 1);
    if (path === "/docs/guide") {
      await page.locator(".docs-page article h2").first().waitFor();
      assert.equal(
        await page.locator('.docs-page a[href="https://lumo.org.cn/plugins"]').count(),
        Number(marketplace),
      );
    }
  }
  await page.goto(origin + "/docs/plugins");
  await page.waitForURL(origin + (platformFeatures ? "/docs/plugins" : "/docs/guide"));
  await page
    .getByRole("heading", {
      name: platformFeatures ? "插件开发指南" : "使用指南",
      exact: true,
    })
    .first()
    .waitFor();
  if (!platformFeatures) {
    assert.equal(await page.getByRole("heading", { name: "角色模式与自动协作" }).count(), 0);
    await page.goto(origin + "/console");
    await page.waitForURL(origin + (marketplace ? "/plugins" : "/"));
  } else {
    await page.route("**/v1/auth/me", (route) =>
      route.fulfill({ json: { user: { id: "qa", name: "验收用户", role: "publisher" } } }),
    );
    await page.route("**/v1/publisher/plugins", (route) =>
      route.fulfill({ json: { plugins: [{ ...generalPlugin, releaseStatus: "published" }] } }),
    );
    await page.goto(origin + "/console");
    await page.getByRole("heading", { name: "我的插件", exact: true }).waitFor();
    const search = page.getByRole("searchbox", { name: "搜索我的插件" });
    const plugins = page.getByRole("region", { name: "我的插件列表" });
    await plugins.waitFor();
    await search.fill("没有这个插件");
    await page.getByRole("heading", { name: "没有匹配的插件" }).waitFor();
    await search.fill("knowledge-studio");
    await plugins.waitFor();
  }
  await writeFile(
    join(output, "market-responsive-result.json"),
    JSON.stringify({ passed: true, platformFeatures, marketplace, results }, null, 2),
  );
  console.log(
    marketplace
      ? "PASS plugin market layout, search and metadata at six viewport widths"
      : "PASS closed marketplace redirects and hidden links at six viewport widths",
  );
} finally {
  await browser.close();
}
