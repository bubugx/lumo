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
  await page.setViewportSize({ width: 1050, height: 700 });
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  const workbench = page.locator(".main-shell");
  for (const [button, indicator] of [
    ["Chats", "What would you like to do?"],
    ["Schedules", "Scheduled tasks"],
    ["Tasks", "Needs clarification"],
    ["Tools setup", "MCP tools"],
  ]) {
    await navigation.getByRole("button", { name: button, exact: true }).click();
    await workbench.getByText(indicator, { exact: true }).first().waitFor();
    assert.doesNotMatch(await workbench.innerText(), /\p{Script=Han}/u, button);
    await expectNoPageOverflow(page);
  }
  await navigation.getByRole("button", { name: "Chats", exact: true }).click();
  const quickStarts = page.getByRole("region", { name: "Quick starts", exact: true });
  const editQuickStarts = quickStarts.getByRole("button", { name: "Customize", exact: true });
  await editQuickStarts.click();
  const editor = page.getByRole("dialog", { name: "Customize quick starts" });
  const firstPrompt = editor.getByRole("button", { name: "Turn an idea into a plan", exact: true });
  await firstPrompt.press("Alt+ArrowDown");
  assert.equal(await firstPrompt.evaluate((button) => button === document.activeElement), true);
  assert.equal(
    (await editor.locator(".quick-start-select").first().textContent()).trim(),
    "Debug a problem",
  );
  await editor.getByRole("button", { name: "Checklist", exact: true }).click();
  assert.equal(
    await editor
      .getByRole("button", { name: "Checklist", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  const icon = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 80;
    canvas.height = 40;
    const context = canvas.getContext("2d");
    context.fillStyle = "#e32636";
    context.fillRect(0, 0, 80, 40);
    return canvas.toDataURL().split(",")[1];
  });
  await editor.locator('input[type="file"]').setInputFiles({
    name: "wide-icon.png",
    mimeType: "image/png",
    buffer: Buffer.from(icon, "base64"),
  });
  const uploaded = editor
    .getByRole("button", { name: "Replace image", exact: true })
    .locator("img");
  await uploaded.waitFor();
  assert.deepEqual(
    await uploaded.evaluate(async (image) => {
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 128;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return [context.getImageData(0, 0, 1, 1).data[3], context.getImageData(64, 64, 1, 1).data[3]];
    }),
    [0, 255],
  );
  await editor.getByRole("button", { name: 'Delete prompt "Summarize research"' }).click();
  await editor.getByRole("button", { name: "Add prompt", exact: true }).click();
  await editor.getByRole("textbox", { name: "Prompt title" }).fill("Fixture prompt");
  await editor
    .getByRole("textbox", { name: "Quick-start prompt" })
    .fill("Keep this text unchanged.");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await editQuickStarts.waitFor();
  assert.deepEqual(await quickStarts.locator(".quick-start-card strong").allTextContents(), [
    "Debug a problem",
    "Turn an idea into a plan",
    "Get to know a project",
    "Fixture prompt",
  ]);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await switchLanguage(page, "en", "简体中文");
  const chineseNavigation = page.getByRole("navigation", { name: "主导航" });
  await chineseNavigation.getByRole("button", { name: "会话", exact: true }).click();
  const savedStarts = page.getByRole("region", { name: "快速开始" });
  await savedStarts.getByText("一起排查问题", { exact: true }).waitFor();
  await page.reload();
  await savedStarts.getByText("一起排查问题", { exact: true }).waitFor();
  assert.deepEqual(await savedStarts.locator(".quick-start-card strong").allTextContents(), [
    "一起排查问题",
    "把想法变成方案",
    "快速理解项目",
    "Fixture prompt",
  ]);
  assert.equal(await savedStarts.locator(".quick-start-card").nth(1).locator("img").count(), 1);
  await savedStarts.getByRole("button", { name: "自定义", exact: true }).click();
  const chineseEditor = page.getByRole("dialog", { name: "自定义快速开始" });
  await chineseEditor.getByRole("button", { name: "恢复默认", exact: true }).click();
  await chineseEditor.getByRole("button", { name: "保存", exact: true }).click();
  await savedStarts.getByText("整理资料与结论", { exact: true }).waitFor();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await switchLanguage(page, "zh-CN", "English");
  await navigation.getByRole("button", { name: "Chats", exact: true }).click();
  await quickStarts.getByText("Summarize research", { exact: true }).waitFor();
  assert.equal(await quickStarts.getByText("Fixture prompt", { exact: true }).count(), 0);
  await page.context().close();
  assert.deepEqual(errors, []);
  console.log(
    "Desktop locale selection, persistence, system change, English workbench layouts, and quick-start editing passed.",
  );
} finally {
  await browser.close();
}
