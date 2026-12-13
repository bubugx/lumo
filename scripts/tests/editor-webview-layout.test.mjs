import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { compileNativeScript } from "../../apps/desktop/scripts/build-native-scripts.mjs";

test("native webview overlays follow their anchors on engines without CSS anchor layout", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    const source = await compileNativeScript("editor_extensions/webview-layout");
    await page.setContent(
      '<div id="anchor" style="position:absolute;left:40px;top:30px;width:600px;height:400px"></div><div id="overlay" style="position:fixed"></div>',
    );
    await page.evaluate((source) => {
      const supports = CSS.supports;
      CSS.supports = () => false;
      try {
        (0, eval)(source);
      } finally {
        CSS.supports = supports;
      }
      document
        .querySelector("#anchor")
        .style.setProperty("anchor-name", "--overlay-anchor-fixture");
      document
        .querySelector("#overlay")
        .style.setProperty("position-anchor", "--overlay-anchor-fixture");
    }, source);
    const box = () => page.locator("#overlay").boundingBox();
    await page.waitForFunction(() => document.querySelector("#overlay").style.width === "600px");
    assert.deepEqual(await box(), { x: 40, y: 30, width: 600, height: 400 });
    assert.equal(
      await page.locator("#anchor").evaluate((node) => node.style.getPropertyValue("anchor-name")),
      "--overlay-anchor-fixture",
    );
    await page.locator("#anchor").evaluate((node) => {
      Object.assign(node.style, { left: "90px", top: "100px", width: "300px", height: "200px" });
    });
    await page.waitForFunction(() => document.querySelector("#overlay").style.width === "300px");
    assert.deepEqual(await box(), { x: 90, y: 100, width: 300, height: 200 });
    await page.locator("#overlay").evaluate((node) => {
      node.style.removeProperty("position-anchor");
      node.style.setProperty("color", "red");
    });
    assert.equal(
      await page
        .locator("#overlay")
        .evaluate((node) => node.style.getPropertyValue("--lumo-position-anchor")),
      "",
    );
    assert.equal(await page.locator("#overlay").evaluate((node) => node.style.color), "red");
  } finally {
    await browser.close();
  }
});

test("editor hovers stay inside their native region, flip below top-edge targets and scroll long content", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } });
    await page.setContent(
      '<div class="part editor" style="position:absolute;left:20px;top:40px;width:280px;height:260px"><button id="target">查找</button></div>',
    );
    await page.evaluate(await compileNativeScript("editor_extensions/hover-layout"));
    await page.locator("#target").dispatchEvent("pointerover");
    await page.evaluate(() => {
      const hover = document.createElement("div");
      hover.className = "monaco-hover";
      hover.textContent = "悬浮说明";
      Object.assign(hover.style, {
        position: "fixed",
        left: "260px",
        top: "-35px",
        width: "240px",
        height: "80px",
      });
      document.body.append(hover);
    });
    await page.waitForFunction(
      () => document.querySelector(".monaco-hover").getBoundingClientRect().top >= 48,
    );
    const within = async () => {
      const box = await page.locator(".monaco-hover").boundingBox(),
        part = await page.locator(".part.editor").boundingBox();
      assert.ok(
        box.x >= part.x &&
          box.y >= part.y &&
          box.x + box.width <= part.x + part.width &&
          box.y + box.height <= part.y + part.height,
        JSON.stringify({ box, part }),
      );
    };
    await within();
    assert.ok(
      (await page.locator(".monaco-hover").boundingBox()).y >=
        (await page.locator("#target").boundingBox()).y +
          (await page.locator("#target").boundingBox()).height,
    );
    await page.evaluate(() => {
      const hover = document.querySelector(".monaco-hover");
      hover.style.height = "1000px";
      hover.textContent = "悬浮说明\n".repeat(100);
      hover.style.whiteSpace = "pre-wrap";
      Object.assign(document.querySelector(".part.editor").style, {
        width: "180px",
        height: "140px",
      });
    });
    await page.waitForFunction(
      () => document.querySelector(".monaco-hover").getBoundingClientRect().height <= 124,
    );
    await within();
    assert.ok(
      await page
        .locator(".monaco-hover")
        .evaluate(
          (node) =>
            node.scrollHeight > node.clientHeight && getComputedStyle(node).overflowY === "auto",
        ),
    );
  } finally {
    await browser.close();
  }
});

test("native edit menu sends undo/redo to Monaco and leaves ordinary and Find inputs to WebKit", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<div class="monaco-editor"><textarea class="inputarea"></textarea><div class="find-widget"><input id="find"></div></div><input id="ordinary">',
    );
    const script = await compileNativeScript("editor_extensions/edit-shortcut");
    const events = [];
    await page.exposeFunction("keyObserved", (value) => events.push(value));
    await page.evaluate(() =>
      document.addEventListener("keydown", (event) => {
        window.keyObserved({
          key: event.key,
          code: event.keyCode,
          meta: event.metaKey,
          shift: event.shiftKey,
        });
        event.preventDefault();
      }),
    );
    for (const action of ["undo", "redo"]) {
      await page.locator("textarea").focus();
      assert.equal(
        await page.evaluate(script.replace("__LUMO_EDIT_ACTION__", JSON.stringify(action))),
        true,
      );
    }
    assert.deepEqual(events, [
      { key: "z", code: 90, meta: true, shift: false },
      { key: "z", code: 90, meta: true, shift: true },
    ]);
    for (const selector of ["#find", "#ordinary"]) {
      await page.locator(selector).focus();
      assert.equal(await page.evaluate(script.replace("__LUMO_EDIT_ACTION__", '"undo"')), false);
    }
    assert.equal(events.length, 2);
  } finally {
    await browser.close();
  }
});
