import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const labels = {
  en: { settings: "Settings", language: "Interface language", follow: "Follow system" },
  "zh-CN": { settings: "设置", language: "界面语言", follow: "跟随系统" },
};

export async function verifyMobileLanguages({
  browser,
  address,
  fixtureLink,
  screenshots,
  engine,
}) {
  const pages = [];
  const cases = [];
  async function open(locale, viewport, paired = false) {
    const context = await browser.newContext({
      locale,
      viewport,
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    await context.addInitScript(
      (link) => {
        localStorage.setItem("lumo.telemetry", "false");
        if (link) localStorage.setItem("lumo.pairing", link);
      },
      paired ? fixtureLink : null,
    );
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(15_000);
    pages.push({ context, errors });
    return page;
  }

  async function assertSettings(page, locale, preference) {
    const { language, follow } = labels[locale];
    await page.getByRole("radiogroup", { name: language, exact: true }).waitFor();
    await page.getByRole("radio", { name: follow, exact: true }).waitFor();
    await page.waitForFunction((expected) => document.documentElement.lang === expected, locale);
    assert.equal(
      await page.getByTestId(`mobile-language-${preference}`).getAttribute("aria-checked"),
      "true",
    );
  }

  async function capture(page, name) {
    const bounds = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      clippedTabs: Array.from(
        document.querySelectorAll('[data-testid="mobile-bottom-navigation"] [role="tab"]'),
      ).flatMap((tab) => {
        const range = document.createRange();
        range.selectNodeContents(tab.lastElementChild);
        const box = tab.getBoundingClientRect();
        const text = range.getBoundingClientRect();
        return text.left < box.left - 1 || text.right > box.right + 1 ? [tab.ariaLabel] : [];
      }),
    }));
    assert(bounds.scrollWidth <= bounds.width + 1, `${name} overflows horizontally`);
    assert.deepEqual(bounds.clippedTabs, [], `${name} clips bottom navigation text`);
    await page.screenshot({ path: join(screenshots, `mobile-language-${name}.png`) });
    cases.push(name);
  }

  try {
    const narrow = { width: 320, height: 740 };
    const chinese = await open("zh-TW", narrow);
    await chinese.goto(`${address}/#/settings`);
    await assertSettings(chinese, "zh-CN", "system");
    await capture(chinese, "zh-settings-320");
    await chinese.getByRole("radio", { name: "English", exact: true }).press("Space");
    await assertSettings(chinese, "en", "en");
    await chinese.reload();
    await assertSettings(chinese, "en", "en");
    await chinese.getByRole("radio", { name: "Follow system", exact: true }).click();
    await assertSettings(chinese, "zh-CN", "system");
    await chinese.evaluate(() => {
      Object.defineProperty(navigator, "languages", { configurable: true, value: ["ja-JP"] });
      window.dispatchEvent(new Event("languagechange"));
    });
    await assertSettings(chinese, "en", "system");
    await capture(chinese, "en-settings-320");

    const fallback = await open("ar-SA", narrow);
    await fallback.goto(`${address}/#/settings`);
    await assertSettings(fallback, "en", "system");
    await fallback.getByRole("radio", { name: "简体中文", exact: true }).click();
    await assertSettings(fallback, "zh-CN", "zh-CN");
    await fallback.reload();
    await assertSettings(fallback, "zh-CN", "zh-CN");
    await fallback.getByRole("radio", { name: "跟随系统", exact: true }).click();
    await assertSettings(fallback, "en", "system");
    await fallback.getByRole("tab", { name: "Devices", exact: true }).click();
    await fallback.getByRole("button", { name: "Scan to connect", exact: true }).waitFor();
    await capture(fallback, "en-unpaired-320");
    await fallback.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("Denied", "NotAllowedError");
      };
    });
    await fallback.getByRole("button", { name: "Scan to connect", exact: true }).click();
    await fallback
      .getByText("Camera permission is off. Allow access in browser settings and try again.", {
        exact: true,
      })
      .waitFor();
    await capture(fallback, "en-scan-permission-320");

    const paired = await open("en-US", narrow, true);
    await paired.goto(address);
    await paired.getByRole("textbox", { name: "Task message", exact: true }).waitFor();
    await paired.getByText("Computer 1", { exact: true }).waitFor();
    await capture(paired, "en-conversation-320");
    await paired.getByRole("button", { name: "Switch conversation", exact: true }).click();
    await paired.getByRole("dialog", { name: "Conversation list", exact: true }).waitFor();
    await capture(paired, "en-conversation-list-320");
    await paired.getByRole("button", { name: "Search conversations", exact: true }).click();
    const search = paired.getByRole("textbox", { name: "Search conversations", exact: true });
    await search.waitFor();
    assert.equal(await search.getAttribute("placeholder"), "Search chats or projects");
    assert(
      await search.evaluate((input) => {
        const style = getComputedStyle(input);
        const line = document.createElement("canvas").getContext("2d");
        line.font = style.font;
        const available =
          input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return line.measureText(input.placeholder).width <= available;
      }),
      "The English search placeholder fits at 320 px",
    );
    await capture(paired, "en-search-320");
    await paired.getByRole("button", { name: "Cancel search", exact: true }).click();
    await paired.getByRole("button", { name: "Settings", exact: true }).click();
    await assertSettings(paired, "en", "system");

    for (const viewport of [narrow, { width: 393, height: 852 }, { width: 720, height: 900 }]) {
      await paired.setViewportSize(viewport);
      await paired.getByRole("tab", { name: "Tasks", exact: true }).click();
      const review = paired.getByRole("tab", { name: "Awaiting review 2", exact: true });
      await review.waitFor();
      await capture(paired, `en-task-inbox-${viewport.width}`);
      await review.tap();
      await paired
        .getByRole("button", { name: "View task: 移动端任务详情调整", exact: true })
        .click();
      await paired.getByText("Task details", { exact: true }).waitFor();
      await capture(paired, `en-task-details-${viewport.width}`);
      await paired.getByRole("tab", { name: "Devices", exact: true }).click();
      await paired.getByText("Computer connected", { exact: true }).waitFor();
      await capture(paired, `en-device-${viewport.width}`);
    }

    await paired.setViewportSize(narrow);
    await paired.getByRole("tab", { name: "Tasks", exact: true }).click();
    await paired.getByText("Schedules", { exact: true }).click();
    await paired.getByText(/Schedules: \d+ · Managed by the connected computer/).waitFor();
    await capture(paired, "en-schedules-320");
    await paired.getByRole("button", { name: "New", exact: true }).click();
    await paired.getByText("Schedule name", { exact: true }).waitFor();
    await capture(paired, "en-schedule-editor-320");
    await paired.getByRole("tab", { name: "Lumo Assistant", exact: true }).click();
    await paired.getByText("Lumo Assistant", { exact: true }).waitFor();
    await capture(paired, "en-assistant-320");

    for (const { errors } of pages) assert.deepEqual(errors, []);
    await writeFile(
      join(screenshots, `mobile-language-${engine}.json`),
      `${JSON.stringify({ engine, browserVersion: browser.version(), passed: true, cases }, null, 2)}\n`,
    );
    console.log(
      `PASS mobile languages: device locale, persistence, live switching and ${cases.length} rendered checks in ${engine}`,
    );
  } finally {
    await Promise.all(pages.map(({ context }) => context.close()));
  }
}
