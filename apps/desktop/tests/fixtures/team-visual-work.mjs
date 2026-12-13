// Real files and a real browser inside the deterministic protocol fixture.
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";

export async function visualWork(task, prompt, root) {
  if (task === "DESIGN") {
    const design = {
      id: "VISUAL_BASELINE_TOKEN",
      font: "Arial",
      background: "rgb(244, 242, 237)",
      text: "rgb(34, 43, 52)",
      accent: "#3e6658",
      spacing: 24,
      title: 32,
    };
    writeFileSync(join(root, "visual-design.json"), JSON.stringify(design));
    writeFileSync(
      join(root, "visual-design.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="640"><rect width="1000" height="640" fill="#f4f2ed"/><rect x="48" y="54" width="904" height="532" rx="22" fill="#fff"/><text x="86" y="115" font-family="Arial" font-size="32" fill="#222b34">Project desk</text><path d="M86 144H910" stroke="#d4ddd7"/><rect x="86" y="175" width="824" height="160" rx="12" fill="#edf3ef"/><text x="110" y="218" font-family="Arial" font-size="20" fill="#3e6658">One clear view of your work.</text></svg>',
    );
    return "VISUAL_BASELINE_TOKEN: visual-design.json + visual-design.svg; 24px spacing, 32px title, Arial, muted green action. Engineering must read the saved file; visual reviewer checks actual desktop and narrow screen.";
  }
  if (task === "CONTRACT")
    return "Intermediate technical contract: preserve the original design tokens and use native accessible buttons. This handoff does not repeat the design baseline.";
  if (task === "UI") {
    assert(
      prompt.includes("VISUAL_BASELINE_TOKEN"),
      "transitive design baseline missing from UI context",
    );
    assert(prompt.includes("design_preview"), "UI design consumption instructions missing");
    const d = JSON.parse(readFileSync(join(root, "visual-design.json"), "utf8"));
    const html =
      '<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>*{box-sizing:border-box}body{margin:0;background:' +
      d.background +
      ";color:" +
      d.text +
      ";font:15px/1.65 " +
      d.font +
      ",sans-serif;padding:48px}main{max-width:1000px;margin:auto;background:#fff;border:1px solid #d4ddd7;border-radius:22px;padding:36px}header{display:flex;align-items:center;justify-content:space-between;gap:24px;padding-bottom:24px;border-bottom:1px solid #d4ddd7}h1{font-size:" +
      d.title +
      "px;letter-spacing:-1px;margin:0}small{color:#75847b}button{border:0;border-radius:8px;padding:12px 18px;font:inherit;background:" +
      d.accent +
      ";color:white;cursor:pointer}.hero{padding:" +
      d.spacing +
      'px;background:#edf3ef;border-radius:12px;margin:24px 0}h2{font-size:20px;margin:0 0 8px}.cards{display:grid;grid-template-columns:1fr 1fr;gap:24px}.cards article{padding:24px;border:1px solid #d4ddd7;border-radius:12px}p{margin:0}#notice{margin-top:24px;color:#3e6658}@media(max-width:600px){body{padding:16px}main{padding:22px}header{align-items:flex-start;flex-direction:column}.cards{grid-template-columns:1fr}h1{font-size:28px}}</style><main><header><div><small>WORKSPACE / OVERVIEW</small><h1>Project desk</h1></div><button onclick="document.getElementById(&quot;notice&quot;).textContent=&quot;Project created&quot;">New project</button></header><section class="hero"><h2>One clear view of your work.</h2><p>Organize decisions, delivery and progress in one place.</p></section><div class="cards"><article><small>ACTIVE PROJECTS</small><h2>Product workspace</h2><p>Review the next milestone and its owners.</p></article><article><small>NEXT DELIVERY</small><h2>Design handoff</h2><p>Keep the visual baseline connected to the implementation.</p></article></div><p id="notice" role="status"></p></main></html>';
    writeFileSync(join(root, "visual-index.html"), html);
    writeFileSync(
      join(root, "VISUAL-RUN.md"),
      "Open visual-index.html. The original design tokens are in visual-design.json.",
    );
    return "Actual UI implemented at visual-index.html from VISUAL_BASELINE_TOKEN. Visual reviewer must open the product page and compare 1280/390 widths, title, colors, spacing and primary action.";
  }
  if (task === "VISUAL") {
    const { chromium } = await import("playwright");
    assert(
      prompt.includes("VISUAL_BASELINE_TOKEN"),
      "transitive design baseline missing from visual reviewer",
    );
    assert(prompt.includes("实际浏览器/客户端"), "visual verification instructions missing");
    const d = JSON.parse(readFileSync(join(root, "visual-design.json"), "utf8")),
      server = createServer((req, res) => {
        res.setHeader("content-type", "text/html");
        res.end(readFileSync(join(root, "visual-index.html")));
      });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    let browser;
    try {
      browser = await chromium.launch({ channel: "chrome", headless: true });
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.goto("http://127.0.0.1:" + server.address().port);
      assert.equal(
        await page.locator("body").evaluate((e) => getComputedStyle(e).backgroundColor),
        d.background,
      );
      assert.equal(await page.locator("h1").evaluate((e) => getComputedStyle(e).fontSize), "32px");
      assert.equal(
        await page.locator(".hero").evaluate((e) => getComputedStyle(e).paddingLeft),
        "24px",
      );
      assert.equal(
        await page
          .locator("body")
          .evaluate((e) => getComputedStyle(e).fontFamily.includes("Arial")),
        true,
      );
      await page.getByRole("button", { name: "New project" }).click();
      await page.getByRole("status").filter({ hasText: "Project created" }).waitFor();
      await page.screenshot({ path: join(root, "visual-desktop.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      assert(await page.locator("html").evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
      assert.equal(
        await page
          .locator(".cards")
          .evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(" ").length),
        1,
      );
      await page.screenshot({ path: join(root, "visual-mobile.png"), fullPage: true });
      writeFileSync(
        join(root, "visual-report.json"),
        JSON.stringify({
          passed: true,
          actualBrowser: true,
          designBaseline: d.id,
          viewports: [1280, 390],
          checks: [
            "saved design tokens consumed",
            "actual colors, typography and spacing",
            "primary action works",
            "narrow layout and no horizontal overflow",
          ],
          screenshots: ["visual-desktop.png", "visual-mobile.png"],
        }),
      );
    } finally {
      await browser?.close();
      await new Promise((r) => server.close(r));
    }
    return "Visual verification passed after opening the actual implementation in Chrome at 1280 and 390px. Compared saved baseline typography/colors/spacing, checked primary action and narrow layout. Evidence: visual-report.json, visual-desktop.png, visual-mobile.png.";
  }
  return "";
}
