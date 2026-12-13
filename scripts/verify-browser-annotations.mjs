import { compileNativeScript } from "../apps/desktop/scripts/build-native-scripts.mjs";
import { chromium } from "playwright";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const source = await compileNativeScript("browser-picker");
// Use the real injection; capture only its native navigation boundary.
const injected = source
  .replace(
    /const report = \(scheme, payload\) => \{[\s\S]*?\n {2}\};/,
    "const report = (scheme,payload) => { window.__reports.push({scheme,payload}); };",
  )
  .replace('mode: "closed"', 'mode: "open"');
assert.notEqual(injected, source);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 650 } });
  await page.setContent(
    '<title>Annotation fixture</title><div style="padding:100px 20px;height:1200px"><a id="react" href="https://example.com">React</a><p id="details">Element details <input value="private value"><textarea>private text</textarea></p></div>',
  );
  await page.evaluate(() => (window.__reports = []));
  await page.addScriptTag({ content: injected });
  await page.evaluate(() => window.__lumoPicker.setActive(true));
  await page.locator("#react").click();
  await page.getByRole("dialog", { name: "节点标注" }).waitFor();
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
    path: resolve("work/deploy/screenshots/browser-annotation-cancelled.png"),
  });
  await page.evaluate(() => window.__lumoPicker.setActive(true));
  await page.locator("#react").click();
  await page.getByRole("textbox", { name: "节点标注内容" }).fill("将这里的链接样式改得更突出");
  await page.screenshot({ path: resolve("work/deploy/screenshots/browser-annotation.png") });
  await writeFile(
    "work/deploy/workbench-browser-annotation-result.json",
    JSON.stringify(
      {
        passed: true,
        checkedAt: new Date().toISOString(),
        checks: [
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
    "PASS selected-node annotation, explicit add to chat, reselect, private-form redaction and cancellation",
  );
} finally {
  await browser.close();
}
