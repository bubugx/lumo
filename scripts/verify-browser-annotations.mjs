import { compileNativeScript } from "../apps/desktop/scripts/build-native-scripts.mjs";
import { chromium, webkit } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const source = await compileNativeScript("browser-picker");
const output = resolve(process.env.LUMO_QA_OUTPUT || "work/deploy");
await mkdir(resolve(output, "screenshots"), { recursive: true });
// Use the real injection; capture only its native navigation boundary.
const injected = source
  .replace(
    /const report = \(scheme, payload\) => \{[\s\S]*?\n {2}\};/,
    "const report = (scheme,payload) => { window.__reports.push({scheme,payload}); };",
  )
  .replace('mode: "closed"', 'mode: "open"');
assert.notEqual(injected, source);
const browser =
  process.env.LUMO_QA_BROWSER === "webkit"
    ? await webkit.launch({ headless: true })
    : await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 650 } });
  await page.setContent(
    `<meta http-equiv="Content-Security-Policy" content="style-src 'self'">
    <title>Annotation fixture</title><div><a id="react" href="https://example.com">React</a><p id="details">Element details <input value="private value"><textarea>private text</textarea></p></div>`,
  );
  await page.evaluate(() => {
    window.__reports = [];
    document.body.style.cssText = "padding:100px 20px;height:1200px;background:#cf564d;";
  });
  await page.addScriptTag({ content: injected });
  await page.evaluate(() => window.__lumoPicker.setActive(true));
  await page.locator("#react").click();
  const dialog = page.getByRole("dialog", { name: "节点标注" });
  await dialog.waitFor();
  for (const [scheme, surface, accent, onAccent, soft] of [
    ["light", "#ffffff", "#555555", "#ffffff", "#fafafa"],
    ["dark", "#242424", "#e1e1e1", "#202020", "#202020"],
    ["dark", "#242424", "#7769b2", "#ffffff", "#353141"],
  ]) {
    await page.evaluate(
      ({ scheme, surface, accent, onAccent, soft }) =>
        window.__lumoPicker.setTheme({
          scheme,
          colors: { surface, accent, soft, "on-accent": onAccent },
        }),
      { scheme, surface, accent, onAccent, soft },
    );
    const colors = await dialog.evaluate((card) => {
      const [cancel, reselect, add] = card.querySelectorAll("button");
      const color = (element, property) => getComputedStyle(element)[property];
      return [
        color(card, "backgroundColor"),
        color(add, "backgroundColor"),
        color(add, "color"),
        color(cancel, "backgroundColor"),
        color(reselect, "backgroundColor"),
      ];
    });
    assert.deepEqual(
      colors,
      [surface, accent, onAccent, soft, soft].map(
        (hex) =>
          `rgb(${hex
            .slice(1)
            .match(/../g)
            .map((value) => parseInt(value, 16))
            .join(", ")})`,
      ),
    );
    await page.screenshot({
      path: resolve(output, "screenshots", `picker-${accent.slice(1)}.png`),
    });
  }
  assert.equal(await page.evaluate(() => window.__reports.length), 0);
  await page.getByRole("textbox", { name: "节点标注内容" }).fill("把这个链接改成主要按钮");
  const card = await page.getByRole("dialog").boundingBox();
  assert.ok(
    card.x >= 0 && card.y >= 0 && card.x + card.width <= 900 && card.y + card.height <= 650,
  );
  await page.getByRole("button", { name: "添加到会话" }).click();
  const result = await page.evaluate(() => window.__reports.at(-1));
  assert.equal(result.scheme, "lumo-pick");
  assert.equal(result.payload.annotation, "把这个链接改成主要按钮");
  assert.equal(result.payload.selector, "a#react");
  assert.equal(result.payload.text, "React");
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.evaluate(() => window.__lumoPicker.setActive(true));
  await page.locator("#details").click({ position: { x: 2, y: 2 } });
  await page.getByRole("textbox", { name: "节点标注内容" }).fill("不要发送此标注");
  await page.getByRole("button", { name: "重新选择" }).click();
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.locator("#details").click({ position: { x: 2, y: 2 } });
  await page.getByRole("button", { name: "添加到会话" }).click();
  const sanitized = await page.evaluate(() => window.__reports.at(-1).payload);
  assert.ok(!sanitized.html.includes("private"));
  assert.ok(!sanitized.text.includes("private"));
  assert.equal(sanitized.annotation, "");
  await page.evaluate(() => window.__lumoPicker.setActive(true));
  await page.locator("#react").click();
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => window.__reports.at(-1).scheme), "lumo-cancel");
  await page.screenshot({
    path: resolve(output, "screenshots/browser-annotation-cancelled.png"),
  });
  await page.evaluate(() => window.__lumoPicker.setActive(true));
  await page.locator("#react").click();
  await page.getByRole("textbox", { name: "节点标注内容" }).fill("将这里的链接样式改得更突出");
  await page.screenshot({ path: resolve(output, "screenshots/browser-annotation.png") });
  await writeFile(
    resolve(output, "workbench-browser-annotation-result.json"),
    JSON.stringify(
      {
        passed: true,
        checkedAt: new Date().toISOString(),
        checks: [
          "solid dialog surface and themed buttons under a restrictive style policy",
          "light, dark and custom palette updates while the dialog is open",
          "selection waits for annotation confirmation",
          "card stays in viewport",
          "annotation and DOM reference delivered together",
          "reselect does not submit",
          "form values excluded",
          "Escape cancels",
        ],
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS opaque picker and theme styles under CSP, submission, reselect, private-form redaction and cancellation",
  );
} finally {
  await browser.close();
}
