import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function verifySettingsReadability({ page, origin, output }) {
  const samples = [];
  for (const theme of ["light", "dark"]) {
    for (const panel of ["general", "models", "availability", "permissions"]) {
      await page.goto(`${origin}?panel=${panel}&theme=${theme}`);
      await page.waitForLoadState("networkidle");
      if (panel === "general") {
        const trigger = page.getByRole("button", { name: "使用说明", exact: true });
        await trigger.focus();
        assert.notEqual(
          await trigger.evaluate((element) => getComputedStyle(element).boxShadow),
          "none",
        );
        await page.keyboard.press("Enter");
        await page.getByRole("dialog", { name: "语音输入使用说明" }).waitFor();
        await page.screenshot({ path: join(output, `after-keyboard-help-${theme}.png`) });
      }
      const result = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        const rgba = (color) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          return [...context.getImageData(0, 0, 1, 1).data].map((value, index) =>
            index === 3 ? value / 255 : value,
          );
        };
        const luminance = (color) => {
          const values = color.slice(0, 3).map((value) => {
            value /= 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
        };
        return [
          ...document.querySelectorAll(
            ".voice-settings-actions button,.voice-settings-help strong,.voice-settings-help p,.settings-help summary,.settings-help p,.setting-row strong,.setting-row p",
          ),
        ]
          .filter(
            (element) => element.getBoundingClientRect().height > 0 && element.checkVisibility(),
          )
          .map((element) => {
            const chain = [];
            for (let node = element; node; node = node.parentElement)
              chain.push(rgba(getComputedStyle(node).backgroundColor));
            let background = [255, 255, 255];
            for (const color of chain.reverse())
              background = background.map(
                (value, index) => color[index] * color[3] + value * (1 - color[3]),
              );
            const a = luminance(rgba(getComputedStyle(element).color)),
              b = luminance(background);
            return {
              text: element.textContent.trim().slice(0, 60),
              ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100,
            };
          });
      });
      assert(
        result.every((sample) => sample.ratio >= 4.5),
        JSON.stringify({ theme, panel, result }),
      );
      samples.push({ theme, panel, samples: result });
    }
  }
  await page.goto(`${origin}?panel=general&theme=light`);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => (document.body.style.zoom = "2"));
  const zoom = await page.evaluate(() => ({
    viewport: innerWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  assert(zoom.scroll <= zoom.viewport + 1, JSON.stringify(zoom));
  await page.screenshot({ path: join(output, "after-general-200-percent.png") });
  const report = {
    passed: true,
    contrastThreshold: 4.5,
    samples,
    keyboardFocus: true,
    cssZoom200: zoom,
  };
  await writeFile(join(output, "ui-review-verification.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        passed: true,
        contrastSamples: samples.reduce((sum, sample) => sum + sample.samples.length, 0),
        minimumContrast: Math.min(
          ...samples.flatMap((sample) => sample.samples.map((value) => value.ratio)),
        ),
        zoom,
      },
      null,
      2,
    ),
  );
}
