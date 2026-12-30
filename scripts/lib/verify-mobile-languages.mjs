import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const labels = {
  en: { language: "Display language", follow: "Follow system", shares: "Manage shares" },
  "zh-CN": { language: "界面语言", follow: "跟随系统", shares: "分享管理" },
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

  const trigger = (page) => page.getByTestId("mobile-language-trigger");
  const menu = (page, locale) =>
    page.getByRole("radiogroup", { name: labels[locale].language, exact: true });
  const option = (page, preference) => page.getByTestId(`mobile-language-${preference}`);

  async function assertSettings(page, locale, preference) {
    const { language, follow } = labels[locale];
    const value = { system: follow, "zh-CN": "简体中文", en: "English" }[preference];
    await page.getByRole("button", { name: `${language}, ${value}`, exact: true }).waitFor();
    await page.waitForFunction((expected) => document.documentElement.lang === expected, locale);
    await menu(page, locale).waitFor({ state: "detached" });
    assert.equal(await trigger(page).getAttribute("aria-expanded"), "false");
  }

  async function assertMenu(page, locale, preference) {
    await menu(page, locale).waitFor();
    assert.equal(await trigger(page).getAttribute("aria-expanded"), "true");
    assert.deepEqual(
      await menu(page, locale)
        .getByRole("radio")
        .evaluateAll((options) => options.map((option) => option.getAttribute("aria-label"))),
      [labels[locale].follow, "简体中文", "English"],
    );
    assert.equal(await option(page, preference).getAttribute("aria-checked"), "true");
    const bounds = await trigger(page).boundingBox();
    const popup = await menu(page, locale).boundingBox();
    assert(Math.abs(popup.y - bounds.y - bounds.height - 6) <= 2, "Menu opens beneath the trigger");
    assert(popup.x >= bounds.x - 1 && popup.x + popup.width <= bounds.x + bounds.width + 1);
  }

  async function choose(page, locale, value) {
    await trigger(page).click();
    await menu(page, locale).waitFor();
    await option(page, value).click();
  }

  async function assertFocus(page, id) {
    await page.waitForFunction((expected) => document.activeElement?.id === expected, id);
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
      clippedLanguageLabels: Array.from(
        document.querySelectorAll(
          '[data-testid="mobile-language-trigger"] > [dir], [data-testid="mobile-language-menu"] [role="radio"] > [dir]',
        ),
      ).flatMap((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        const box = label.getBoundingClientRect();
        const text = range.getBoundingClientRect();
        return text.left < box.left - 1 || text.right > box.right + 1 ? [label.textContent] : [];
      }),
    }));
    assert(bounds.scrollWidth <= bounds.width + 1, `${name} overflows horizontally`);
    assert.deepEqual(bounds.clippedTabs, [], `${name} clips bottom navigation text`);
    assert.deepEqual(bounds.clippedLanguageLabels, [], `${name} clips language labels`);
    await page.screenshot({ path: join(screenshots, `mobile-language-${name}.png`) });
    cases.push(name);
  }

  try {
    const narrow = { width: 320, height: 740 };
    const chinese = await open("zh-TW", narrow);
    await chinese.goto(`${address}/#/settings`);
    await assertSettings(chinese, "zh-CN", "system");
    await capture(chinese, "zh-settings-320");
    const shares = chinese.getByRole("button", { name: labels["zh-CN"].shares, exact: true });
    const sharesBounds = await shares.boundingBox();
    await trigger(chinese).press("Enter");
    await assertMenu(chinese, "zh-CN", "system");
    assert.deepEqual(
      await shares.boundingBox(),
      sharesBounds,
      "Opening the menu keeps the settings rows in place",
    );
    await capture(chinese, "zh-settings-dropdown-320");
    await assertFocus(chinese, "mobile-language-system");
    await chinese.keyboard.press("ArrowDown");
    await assertFocus(chinese, "mobile-language-zh-CN");
    await chinese.keyboard.press("ArrowDown");
    await assertFocus(chinese, "mobile-language-en");
    assert.equal(await chinese.locator("html").getAttribute("lang"), "zh-CN");
    await chinese.keyboard.press("Space");
    await assertSettings(chinese, "en", "en");
    await assertFocus(chinese, "mobile-language-trigger");
    await chinese.reload();
    await assertSettings(chinese, "en", "en");
    await choose(chinese, "en", "system");
    await assertSettings(chinese, "zh-CN", "system");
    await chinese.evaluate(() => {
      Object.defineProperty(navigator, "languages", { configurable: true, value: ["ja-JP"] });
      window.dispatchEvent(new Event("languagechange"));
    });
    await assertSettings(chinese, "en", "system");
    await capture(chinese, "en-settings-320");
    assert.equal(
      await trigger(chinese)
        .getByText("Display language", { exact: true })
        .evaluate((label) => {
          const text = document.createRange();
          text.selectNodeContents(label);
          return text.getClientRects().length;
        }),
      1,
      "The English setting label fits on one line at 320 px",
    );
    for (const viewport of [narrow, { width: 393, height: 852 }, { width: 720, height: 900 }]) {
      await chinese.setViewportSize(viewport);
      await trigger(chinese).tap();
      await assertMenu(chinese, "en", "system");
      await capture(chinese, `en-settings-dropdown-${viewport.width}`);
      if (viewport.width === 320) {
        await assertFocus(chinese, "mobile-language-system");
        await chinese.keyboard.press("Escape");
      } else {
        await chinese.getByTestId("mobile-language-backdrop").click({ position: { x: 6, y: 6 } });
      }
      await assertSettings(chinese, "en", "system");
      await assertFocus(chinese, "mobile-language-trigger");
    }

    const fallback = await open("ar-SA", narrow);
    await fallback.goto(`${address}/#/settings`);
    await assertSettings(fallback, "en", "system");
    await choose(fallback, "en", "zh-CN");
    await assertSettings(fallback, "zh-CN", "zh-CN");
    await fallback.reload();
    await assertSettings(fallback, "zh-CN", "zh-CN");
    await choose(fallback, "zh-CN", "system");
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
      await paired.getByRole("tab", { name: "Tasks", exact: true }).click();
      await paired.getByRole("heading", { name: "Task details", exact: true }).waitFor();
      await paired.getByRole("button", { name: "Back to list", exact: true }).click();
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
