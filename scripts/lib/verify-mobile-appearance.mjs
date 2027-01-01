import assert from "node:assert/strict";
import { join } from "node:path";

export async function verifyMobileAppearance({ page, address, screenshots, engine }) {
  const trigger = page.getByTestId("mobile-appearance-trigger");
  const menu = page.getByRole("radiogroup", { name: "外观", exact: true });
  const option = (value) => page.getByTestId(`mobile-appearance-${value}`);
  const button = (name) => page.getByRole("button", { name, exact: true });

  async function expectScheme(scheme) {
    await page.waitForFunction((expected) => {
      const root = document.documentElement;
      const canvas = expected === "dark" ? "rgb(32, 32, 32)" : "rgb(252, 252, 252)";
      return (
        root.style.colorScheme === expected && getComputedStyle(root).backgroundColor === canvas
      );
    }, scheme);
  }

  async function choose(value) {
    await trigger.click();
    await menu.waitFor();
    await option(value).click();
    await menu.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.id === "mobile-appearance-trigger");
  }

  async function codeTokenColor(token) {
    const { color, contrast } = await token.evaluate((node) => {
      const color = getComputedStyle(node).color;
      let surface = node;
      let background = getComputedStyle(surface).backgroundColor;
      while (background === "rgba(0, 0, 0, 0)" && surface.parentElement) {
        surface = surface.parentElement;
        background = getComputedStyle(surface).backgroundColor;
      }
      const luminance = (rgb) =>
        rgb
          .match(/\d+/g)
          .slice(0, 3)
          .map((value) => Number(value) / 255)
          .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
          .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
      const foreground = luminance(color);
      const backdrop = luminance(background);
      return {
        color,
        contrast: (Math.max(foreground, backdrop) + 0.05) / (Math.min(foreground, backdrop) + 0.05),
      };
    });
    assert(contrast >= 4.5, `Markdown token has only ${contrast.toFixed(2)}:1 contrast`);
    return color;
  }

  // A clean install follows the OS from the first render and when it changes.
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto(`${address}/#/settings`);
  await button("外观, 跟随系统").waitFor();
  await expectScheme("dark");
  await trigger.click();
  await menu.waitFor();
  assert.equal(await option("system").getAttribute("aria-checked"), "true");
  assert.deepEqual(
    await menu.getByRole("radio").evaluateAll((items) => items.map((item) => item.ariaLabel)),
    ["跟随系统", "浅色", "深色"],
  );
  const popupBackground = await menu.evaluate((node) => getComputedStyle(node).backgroundColor);
  assert.equal(popupBackground, "rgb(36, 36, 36)");
  await page.screenshot({ path: join(screenshots, `mobile-appearance-settings-${engine}.png`) });
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  await page.emulateMedia({ colorScheme: "light" });
  await expectScheme("light");
  await trigger.press("Enter");
  await menu.waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "mobile-appearance-system");
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => document.activeElement?.id === "mobile-appearance-light");
  assert.deepEqual(
    await option("light").evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        background: style.backgroundColor,
        outline: style.outlineStyle,
        labelWeight: getComputedStyle(node.querySelector("[data-select-label]")).fontWeight,
      };
    }),
    { background: "rgb(248, 248, 248)", outline: "none", labelWeight: "600" },
  );
  await page.screenshot({ path: join(screenshots, `mobile-select-focus-${engine}.png`) });
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  await page.emulateMedia({ colorScheme: "dark" });
  await expectScheme("dark");

  // Explicit themes stay selected through OS changes and page reloads.
  await choose("light");
  await expectScheme("light");
  await page.reload();
  await button("外观, 浅色").waitFor();
  await expectScheme("light");
  await page.emulateMedia({ colorScheme: "light" });
  await choose("dark");
  await expectScheme("dark");
  await page.reload();
  await button("外观, 深色").waitFor();
  await expectScheme("dark");
  await choose("system");
  await expectScheme("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expectScheme("dark");

  // Render real paired messages and an overlay, then check live switching
  // leaves the same conversation and draft in place.
  await page.goto(`${address}/#/chat/file-diff-qa`);
  await page.getByText("已完成文件查看器的测试改动。", { exact: true }).waitFor();
  await page.getByText("JSON", { exact: true }).waitFor();
  const history = page.getByTestId("conversation-message-history");
  const stringToken = history.getByText('"ready"', { exact: true });
  const propertyToken = history.getByText('"status"', { exact: true });
  const darkString = await codeTokenColor(stringToken);
  assert.notEqual(await codeTokenColor(propertyToken), darkString);
  const composer = page.getByRole("textbox", { name: "任务消息", exact: true });
  await composer.fill("切换外观后保留的草稿");
  const sendFaceColor = () =>
    button("发送消息").evaluate((node) => getComputedStyle(node.firstElementChild).backgroundColor);
  assert.equal(await sendFaceColor(), "rgb(233, 233, 233)");
  await page.emulateMedia({ colorScheme: "light" });
  await expectScheme("light");
  assert.equal(await sendFaceColor(), "rgb(41, 41, 41)");
  assert.notEqual(await codeTokenColor(stringToken), darkString);
  await codeTokenColor(propertyToken);
  assert.equal(await composer.inputValue(), "切换外观后保留的草稿");
  await page.emulateMedia({ colorScheme: "dark" });
  await expectScheme("dark");
  await composer.blur();
  const text = history.getByText("已完成文件查看器的测试改动。", { exact: true });
  assert.match(await text.evaluate((node) => getComputedStyle(node).color), /^rgb\(2[2-5]\d,/);
  await stringToken.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: join(screenshots, `mobile-appearance-code-${engine}.png`) });
  await button("查看变更 apps/mobile/MessageChanges.tsx").click();
  const diff = page.getByTestId("mobile-file-diff");
  await diff.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  assert.match(
    await diff.evaluate((node) => getComputedStyle(node).backgroundColor),
    /^rgb\((?:[0-5]?\d),/,
  );
  await page.screenshot({ path: join(screenshots, `mobile-appearance-diff-${engine}.png`) });
  await page.emulateMedia({ colorScheme: "light" });
  await expectScheme("light");
  assert.match(
    await diff.evaluate((node) => getComputedStyle(node).backgroundColor),
    /^rgb\(2[2-5]\d,/,
  );
  await diff.getByText("+// MessageChanges.tsx · 第 1 段", { exact: true }).waitFor();
  await button("关闭文件差异").click();
  await diff.waitFor({ state: "hidden" });
  assert.equal(await composer.inputValue(), "切换外观后保留的草稿");

  await page.getByRole("tab", { name: "设备", exact: true }).click();
  await button("让另一台电脑连接这台电脑").click();
  const toggle = page.getByRole("switch", { name: "允许「验收电脑」控屏", exact: true });
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 852 });
    for (const control of [toggle, button("生成 5 分钟连接邀请"), button("添加设备")]) {
      assert.deepEqual(
        await control.evaluate((node) => [
          node.firstElementChild.getBoundingClientRect().height,
          node.getBoundingClientRect().height,
        ]),
        [32, 44],
        await control.getAttribute("aria-label"),
      );
    }
    const title = await page.getByText("已配对电脑", { exact: true }).boundingBox();
    const refresh = await button("刷新已配对电脑").boundingBox();
    assert(
      refresh.x > title.x &&
        Math.abs(refresh.y + refresh.height / 2 - title.y - title.height / 2) < 1,
    );
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: join(screenshots, `mobile-devices-${width}-${engine}.png`) });
  }
  console.log("PASS 设备页连接按钮与控屏开关均为 32 px，触控区域为 44 px，刷新按钮与分组标题同行");
  console.log(
    "PASS mobile appearance: neutral surfaces and send button, system and manual themes, code contrast, and draft and file preview preservation",
  );
}
