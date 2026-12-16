import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { compileNativeScript } from "../../apps/desktop/scripts/build-native-scripts.mjs";
import { readFile } from "node:fs/promises";

test("live workbench resizing retries the latest target and ordinary layout cancels pending drag sizes", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<div class="part panel" style="position:absolute;left:0;top:300px;width:600px;height:100px"></div><div class="monaco-sash horizontal" style="position:absolute;left:0;top:297px;width:600px;height:6px"></div>',
    );
    await page.evaluate(() => {
      window.qaSizes = [];
      window.qaStarts = 0;
      window.qaEnds = 0;
      document.querySelector(".monaco-sash").addEventListener("mousedown", (event) => {
        window.qaStarts++;
        const panel = document.querySelector(".part.panel");
        const initial = panel.getBoundingClientRect(),
          start = event.clientY;
        const move = (event) => {
          if (window.qaPauseDock) return;
          panel.style.height = initial.height + start - event.clientY + "px";
          panel.style.top = initial.bottom - parseFloat(panel.style.height) + "px";
          document.querySelector(".monaco-sash").style.top = parseFloat(panel.style.top) - 3 + "px";
          window.qaSizes.push(parseFloat(panel.style.height));
        };
        window.addEventListener("mousemove", move);
        window.addEventListener(
          "mouseup",
          () => {
            window.qaEnds++;
            window.removeEventListener("mousemove", move);
          },
          { once: true },
        );
      });
    });
    const source = await compileNativeScript("editor_extensions/dock-layout");
    const resize = (size) =>
      page.evaluate(
        source.replace(
          "__LUMO_DOCK__",
          JSON.stringify({ width: 0, panel: { position: "bottom", size } }),
        ),
      );
    await resize(100);
    await page.evaluate(() => {
      window.qaPauseDock = true;
    });
    await page.evaluate(() => {
      window.__lumoQueueDock({ width: 0, panel: { position: "bottom", size: 180 } });
      window.__lumoQueueDock({ width: 0, panel: { position: "bottom", size: 260 } });
    });
    await page.evaluate(() => {
      window.qaPauseDock = false;
    });
    await page.waitForFunction(() => document.querySelector(".part.panel").clientHeight === 260);
    assert.deepEqual(await page.evaluate(() => window.qaSizes), [260]);
    await page.evaluate(() => {
      window.qaPauseDock = true;
    });
    await page.evaluate(() =>
      window.__lumoQueueDock({ width: 0, panel: { position: "bottom", size: 320 } }),
    );
    assert.equal(
      await page.evaluate(
        (source) => {
          window.qaPauseDock = false;
          return (0, eval)(source);
        },
        source.replace(
          "__LUMO_DOCK__",
          JSON.stringify({ width: 0, panel: { position: "bottom", size: 140 } }),
        ),
      ),
      true,
    );
    await page.waitForTimeout(50);
    assert.equal(await page.locator(".part.panel").evaluate((node) => node.clientHeight), 140);
    assert.deepEqual(await page.evaluate(() => window.qaSizes), [260, 140]);
    await page.evaluate(() => {
      for (const size of [300, 360, 220])
        window.__lumoQueueDock({ width: 0, panel: { position: "bottom", size } });
    });
    await page.waitForFunction(() => document.querySelector(".part.panel").clientHeight === 220);
    assert.deepEqual(await page.evaluate(() => window.qaSizes), [260, 140, 300, 360, 220]);
    const starts = await page.evaluate(() => window.qaStarts);
    await page.evaluate(() => {
      for (const size of [280, 320, 260])
        window.__lumoQueueDock({ width: 0, dragging: true, panel: { position: "bottom", size } });
    });
    assert.equal(await page.locator(".part.panel").evaluate((node) => node.clientHeight), 260);
    assert.equal(await page.evaluate(() => window.qaStarts), starts + 1);
    assert.equal(await page.evaluate(() => window.qaStarts - window.qaEnds), 1);
    await page.evaluate(() =>
      window.__lumoQueueDock({
        width: 0,
        dragging: false,
        panel: { position: "bottom", size: 260 },
      }),
    );
    assert.equal(await page.evaluate(() => window.qaStarts - window.qaEnds), 0);
    await page.evaluate(() =>
      window.__lumoQueueDock({
        width: 0,
        dragging: true,
        panel: { position: "bottom", size: 280 },
      }),
    );
    assert.equal(await resize(200), true);
    assert.equal(await page.evaluate(() => window.qaStarts - window.qaEnds), 0);
  } finally {
    await browser.close();
  }
});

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

test("native editor notifications stay beside file lists and above terminals, including narrow and alternate anchors", async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(`
      <html data-lumo-fixed-layout><style>
      body{margin:0}.monaco-workbench{position:relative;width:800px;height:600px}
      .part.editor{position:absolute;left:0;top:0;width:570px;height:500px}
      .notifications-toasts,.notifications-center{position:absolute;right:3px;bottom:3px}
      .notification-toast{margin:4px}.monaco-button{float:right}
      .notification-list-item{height:108px;box-sizing:border-box;padding:10px 5px;display:flex;flex-direction:column-reverse}
      .notification-list-item-main-row{display:flex;flex-grow:1}
      .notification-list-item-message{flex:1;overflow:hidden;line-height:22px}
      .notification-list-item-details-row{display:flex;justify-content:flex-end;height:32px}
      </style><div class="monaco-workbench"><div class="part editor"></div>
      <div class="notifications-toasts visible"><div class="notification-toast-container">
      <div class="notification-toast" style="width:450px"><div class="notifications-list-container" style="width:450px">
      <div class="monaco-scrollable-element" style="width:450px"><div class="monaco-list" style="width:450px">
      <div class="notification-list-item expanded"><div class="notification-list-item-details-row">
      <button class="monaco-button" onclick="window.qaClicked=true">查看输出</button></div>
      <div class="notification-list-item-main-row"><div class="notification-list-item-message">
      ${"任务出现错误。请查看输出结果，了解详细信息。".repeat(12)}
      </div></div></div></div></div></div></div></div></div></div></html>
    `);
    const old = await page.locator(".notifications-toasts").boundingBox();
    assert(old.x + old.width > 570, "Reproduce the notification crossing behind the file list");
    await page.addStyleTag({
      content: await readFile("apps/desktop/src-tauri/src/editor_extensions/workbench.css", "utf8"),
    });
    await page.evaluate(await compileNativeScript("editor_extensions/hover-layout"));
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    for (const layout of [
      { left: 0, top: 0, width: 570, height: 500, anchor: "" },
      { left: 0, top: 0, width: 350, height: 320, anchor: "" },
      { left: 230, top: 0, width: 570, height: 500, anchor: "bottom-left" },
      { left: 230, top: 80, width: 350, height: 320, anchor: "top-right" },
      { left: 0, top: 0, width: 800, height: 600, anchor: "" },
    ]) {
      await page.evaluate(({ left, top, width, height, anchor }) => {
        Object.assign(document.querySelector(".part.editor").style, {
          left: left + "px",
          top: top + "px",
          width: width + "px",
          height: height + "px",
        });
        document.querySelector(".notifications-toasts").className =
          "notifications-toasts visible " + anchor;
      }, layout);
      await page.waitForFunction(() => {
        const editor = document.querySelector(".part.editor").getBoundingClientRect();
        const toast = document.querySelector(".notifications-toasts").getBoundingClientRect();
        return (
          toast.left >= editor.left &&
          toast.right <= editor.right &&
          toast.top >= editor.top &&
          toast.bottom <= editor.bottom
        );
      });
      const overflow = await page
        .locator(".notifications-toasts")
        .evaluate((node) => node.scrollWidth > node.clientWidth);
      assert.equal(overflow, false, JSON.stringify(layout));
      assert(
        await page
          .locator(".notification-list-item-message")
          .evaluate(
            (node) =>
              node.clientHeight > 0 &&
              node.scrollHeight > node.clientHeight &&
              getComputedStyle(node).overflowY === "auto",
          ),
        "Long notification text scrolls while its actions stay visible",
      );
      await page.getByRole("button", { name: "查看输出" }).click();
      assert.equal(await page.evaluate(() => window.qaClicked), true);
    }
    await page.evaluate(() => {
      const node = document.querySelector(".notifications-toasts");
      node.className = "notifications-center";
      node.style.width = "450px";
      node.style.height = "700px";
      document.querySelector(".part.editor").style.height = "200px";
    });
    await page.waitForFunction(
      () => document.querySelector(".notifications-center").getBoundingClientRect().height <= 184,
    );
  } finally {
    await browser.close();
  }
});

test("native edit menu sends undo/redo/select all to Monaco and leaves ordinary and Find inputs to WebKit", async () => {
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
    for (const action of ["undo", "redo", "selectAll"]) {
      await page.locator("textarea").focus();
      assert.equal(
        await page.evaluate(script.replace("__LUMO_EDIT_ACTION__", JSON.stringify(action))),
        true,
      );
    }
    assert.deepEqual(events, [
      { key: "z", code: 90, meta: true, shift: false },
      { key: "z", code: 90, meta: true, shift: true },
      { key: "a", code: 65, meta: true, shift: false },
    ]);
    for (const selector of ["#find", "#ordinary"]) {
      await page.locator(selector).focus();
      for (const action of ["undo", "redo", "selectAll"])
        assert.equal(
          await page.evaluate(script.replace("__LUMO_EDIT_ACTION__", JSON.stringify(action))),
          false,
        );
    }
    assert.equal(events.length, 3);
  } finally {
    await browser.close();
  }
});
