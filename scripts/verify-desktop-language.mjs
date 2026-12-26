import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const origin = process.env.LUMO_DESKTOP_QA_URL || "http://127.0.0.1:1420";
const output = process.env.LUMO_LANGUAGE_QA_OUTPUT;
if (output) await mkdir(output, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });
const errors = [];
async function open(locale, width) {
  const context = await browser.newContext({ locale, viewport: { width, height: 760 } });
  await context.addInitScript(() => localStorage.setItem("lumo.onboarding.v1", "seen"));
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  return page;
}

async function expectLanguage(page, locale) {
  await page.locator(`html[lang="${locale}"]`).waitFor();
  const label = locale === "en" ? "Settings" : "设置";
  await page.getByRole("button", { name: label, exact: true }).waitFor();
}

async function expectNoPageOverflow(page) {
  const { width, content } = await page.evaluate(() => ({
    width: innerWidth,
    content: document.documentElement.scrollWidth,
  }));
  assert.ok(content <= width + 1, `Document is ${content}px wide at ${width}px`);
}

async function expectSettingsLabelsVisible(page) {
  const clipped = await page.locator(".settings-tabs button > span").evaluateAll((labels) =>
    labels.flatMap((label) => {
      const range = document.createRange();
      range.selectNodeContents(label);
      const button = label.closest("button").getBoundingClientRect();
      return [...range.getClientRects()].some((rect) => rect.right > button.right + 1)
        ? [label.textContent]
        : [];
    }),
  );
  assert.deepEqual(clipped, []);
}

async function switchLanguage(page, from, preference) {
  const label = from === "en" ? "Display language" : "界面语言";
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: preference }).click();
}

try {
  for (const [systemLanguage, expected] of [
    ["zh-TW", "zh-CN"],
    ["en-GB", "en"],
    ["fr-FR", "en"],
  ]) {
    const page = await open(systemLanguage, 1440);
    await expectLanguage(page, expected);
    assert.equal(await page.evaluate(() => localStorage.getItem("lumo.language")), null);
    await page.context().close();
  }

  const page = await open("ja-JP", 1050);
  await expectLanguage(page, "en");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const heading = (text) => page.getByRole("heading", { name: text, exact: true, level: 1 });
  await heading("General").waitFor();
  await expectNoPageOverflow(page);
  await expectSettingsLabelsVisible(page);
  await switchLanguage(page, "en", "简体中文");
  await heading("通用").waitFor();
  await expectLanguage(page, "zh-CN");
  assert.equal(await page.evaluate(() => localStorage.getItem("lumo.language")), "zh-CN");

  await page.reload();
  await expectLanguage(page, "zh-CN");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await heading("通用").waitFor();
  await switchLanguage(page, "zh-CN", /^跟随系统/);
  await expectLanguage(page, "en");
  await heading("General").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("lumo.language")), "system");

  await page.evaluate(() => {
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["zh-HK"] });
    window.dispatchEvent(new Event("languagechange"));
  });
  await expectLanguage(page, "zh-CN");
  await page.getByRole("combobox", { name: "界面语言" }).press("Enter");
  await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "option");
  await page.keyboard.press("End");
  await page.waitForFunction(() => document.activeElement?.textContent === "English");
  await page.keyboard.press("Enter");
  await expectLanguage(page, "en");
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Display language",
  );
  await heading("General").waitFor();
  await expectNoPageOverflow(page);

  if (output) {
    await page.screenshot({ path: join(output, "desktop-general-en-1050.png") });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.screenshot({ path: join(output, "desktop-general-en-1440.png") });
  }
  await page.context().close();
  assert.deepEqual(errors, []);
  console.log(
    "Desktop locale selection, persistence, system change, and English general settings passed.",
  );
} finally {
  await browser.close();
}
