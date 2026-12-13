import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];
try {
  const page = await browser.newPage();
  await page.route("**/v1/plugins**", (route) =>
    route.fulfill({
      json: {
        plugins: [
          {
            id: "knowledge-studio",
            official: true,
            author: "管理员",
            version: "0.1.3",
            packageName: "@lumo-app/knowledge-studio",
            manifest: {
              name: "知识空间",
              description:
                "把文档、网页和想法连接起来。导入知识、混合检索、追溯来源，并整理成可交给 Agent 的笔记。",
            },
          },
        ],
      },
    }),
  );
  for (const width of [320, 393, 430, 600, 768, 1280]) {
    await page.setViewportSize({ width, height: 852 });
    await page.goto((process.env.LUMO_WEB_URL || "http://127.0.0.1:1430") + "/plugins");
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
    await mkdir("work/deploy/screenshots", { recursive: true });
    await page.screenshot({ path: `work/deploy/screenshots/market-${width}.png`, fullPage: true });
    results.push({ width, ...metrics });
  }
  await writeFile(
    "work/deploy/market-responsive-result.json",
    JSON.stringify({ passed: true, results }, null, 2),
  );
  console.log(
    "PASS plugin market at 320/393/430/600/768/1280px: single-column mobile cards, usable search, metadata wrapping, top-right badges without overlap, no horizontal overflow",
  );
} finally {
  await browser.close();
}
