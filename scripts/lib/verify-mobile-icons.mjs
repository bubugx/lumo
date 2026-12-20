import assert from "node:assert/strict";

// A rendered page and document.fonts.ready also succeed when a font returned
// 404. Require the icon face itself to load, including its private-use glyph.
export async function verifyMobileIcons(page) {
  const result = await page.evaluate(async () => {
    const icon = [...document.querySelectorAll("div,span")].find((node) =>
      /ionicons/i.test(getComputedStyle(node).fontFamily),
    );
    if (!icon) return { error: "No rendered Ionicons icon found" };
    const family = getComputedStyle(icon).fontFamily;
    const glyph = icon.textContent || "\uF101";
    let timer;
    try {
      const faces = await Promise.race([
        document.fonts.load(`18px ${family}`, glyph),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Icon font did not load within 15 seconds")),
            15000,
          );
        }),
      ]);
      return {
        family,
        glyph,
        faces: faces.map((font) => ({ family: font.family, status: font.status })),
      };
    } catch (error) {
      return { family, error: String(error) };
    } finally {
      clearTimeout(timer);
    }
  });
  assert(!result.error, `Mobile icon font failed: ${result.error}`);
  assert(
    result.faces?.some((font) => /ionicons/i.test(font.family) && font.status === "loaded"),
    "Mobile icon font is missing or not loaded",
  );
  return result;
}

export async function verifyMobileLumoAvatar(page, testId = "mobile-lumo-tab-avatar") {
  const image = page.getByTestId(testId).locator("img");
  await image.waitFor({ state: "attached", timeout: 15000 });
  const result = await image.evaluate(async (element) => {
    await element.decode().catch(() => {});
    return {
      path: new URL(element.currentSrc || element.src).pathname,
      width: element.naturalWidth,
      height: element.naturalHeight,
    };
  });
  assert(
    result.width > 0 && result.height > 0,
    `Mobile Lumo avatar failed to load: ${result.path}`,
  );
  return result;
}
