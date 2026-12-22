import assert from "node:assert/strict";

export async function verifyFilePreviewResize(page) {
  await page.evaluate(() => {
    window.__qa.hub.getState().update({ toolWidth: 650, sidebarCollapsed: true });
    window.__qa.openArtifact("resize-preview.html");
  });
  const divider = page.getByRole("separator", { name: "调整工具面板宽度" });
  const preview = page.locator("iframe.artifact-html");
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await preview.waitFor();
  const frame = await (await preview.elementHandle()).contentFrame();
  await frame.getByRole("heading", { name: "HTML 文件预览" }).waitFor();
  await frame.evaluate(() => (window.previewLoaded = true));

  for (const missedRelease of [false, true]) {
    await divider.hover({ position: { x: 7, y: 420 } });
    const bounds = await divider.boundingBox();
    const width = Number(await divider.getAttribute("aria-valuenow"));
    const before = await frame.evaluate(() => scrollY);
    const y = bounds.y + 420;
    if (missedRelease) {
      await page.evaluate(() => {
        const release = new AbortController();
        window.__qa.previewRelease = release;
        for (const type of ["pointerup", "lostpointercapture"])
          window.addEventListener(type, (event) => event.stopImmediatePropagation(), {
            capture: true,
            signal: release.signal,
          });
      });
    }
    await page.mouse.down();
    await page.mouse.move(bounds.x + 7 - 110, y, { steps: 8 });
    await page.waitForFunction(
      (expected) =>
        Number(
          document.querySelector('[aria-label="调整工具面板宽度"]').getAttribute("aria-valuenow"),
        ) === expected,
      width + 110,
    );
    await page.mouse.up();
    if (missedRelease) {
      await page.evaluate(() => window.__qa.previewRelease.abort());
      assert.equal(await page.locator(".resize-shield").count(), 1);
      await page.mouse.wheel(0, 80);
    }
    await page.locator(".resize-shield").waitFor({ state: "detached" });
    assert.equal(await frame.evaluate(() => scrollY), before);
    await preview.hover();
    await page.mouse.wheel(0, 200);
    await frame.waitForFunction((position) => scrollY > position, before);
  }
  const lower = await frame.evaluate(() => scrollY);
  await page.mouse.wheel(0, -150);
  await frame.waitForFunction((position) => scrollY < position, lower);
  assert.equal(await frame.evaluate(() => window.previewLoaded), true);
  console.log(
    "PASS workbench HTML preview wheel scrolling after normal and interrupted resize without reload",
  );
}
