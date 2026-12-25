import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import type { Snapshot } from "../src/model.ts";

const browser = await chromium.launch(
  process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {},
);
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const read = (name: string) => readFile(new URL("../dist/" + name, import.meta.url), "utf8");
  await page.setContent(await read("panel.html"));
  await page.evaluate(() => {
    const listeners = new Map<string, (detail?: unknown) => void>();
    const counts = { requests: 0, paints: 0 };
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (...args) {
      counts.paints++;
      return fill.apply(this, args);
    };
    Object.assign(window, {
      counts,
      lumo: {
        invoke(method: string) {
          if (method !== "collaboration.snapshot") throw Error(method);
          counts.requests++;
          return new Promise((resolve) => Object.assign(window, { reply: resolve }));
        },
        on(name: string, fn: (detail?: unknown) => void) {
          listeners.set(name, fn);
        },
      },
      emit: (name: string, detail?: unknown) => {
        listeners.get(name)(detail);
      },
    });
  });
  await page.addScriptTag({ content: await read("index.js") });
  const reply = (data: Snapshot) =>
    page.evaluate((value) => Reflect.get(window, "reply")(value), data);
  const emit = (event: string, detail?: object) =>
    page.evaluate(([name, value]) => Reflect.get(window, "emit")(name, value), [event, detail]);
  const counts = () => page.evaluate(() => Reflect.get(window, "counts"));
  const data: Snapshot = {
    session: { id: "a", name: "A" },
    roles: Array.from({ length: 12 }, (_, i) => ({ id: i, name: "成员" + i })),
    run: {
      tasks: [
        { id: 1, roleId: 0, status: "running", title: "<b>task</b>" },
        { id: 2, roleId: 0, status: "completed", title: "done" },
        { id: 3, roleId: 1, status: "pending", title: "queued" },
        { id: 4, roleId: 1, status: "error", title: "review" },
      ],
    },
  };
  await reply(data);
  await page.locator("#seats button").first().click();
  assert.equal(await page.innerText("#task"), "<b>task</b>");
  await emit("context.changed", { scopeChanged: false });
  assert.equal(await page.isVisible("#card"), true);
  await reply(data);
  assert.equal(await page.isVisible("#card"), true);
  assert.equal(await page.innerText("#task"), "<b>task</b>");
  await emit("collaboration.changed");
  data.run.tasks.reverse();
  await reply(data);
  assert.equal(await page.innerText("#task"), "<b>task</b>");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "成员1 · 失败", exact: true }).click();
  assert.equal(await page.innerText("#task"), "review");
  assert.equal(await page.innerText("#state"), "失败");
  await page.keyboard.press("Escape");
  await page.click("#next");
  await page.locator("#seats button").first().click();
  await emit("collaboration.changed");
  await emit("context.changed", { scopeChanged: true });
  await reply(data);
  assert.equal(await page.locator("#seats button").count(), 0);
  assert.equal(await page.isVisible("#card"), false);
  await reply({ ...data, session: { id: "b", name: "B" } });
  assert.equal(await page.innerText("#project"), "B");
  await emit("collaboration.changed");
  const before = await counts();
  await emit("surface.changed", { visible: false });
  await reply(data);
  await emit("collaboration.changed");
  await emit("context.changed", { scopeChanged: false });
  await page.setViewportSize({ width: 980, height: 660 });
  await page.waitForTimeout(250);
  assert.deepEqual(await counts(), before);
  await emit("surface.changed", { visible: true });
  await emit("surface.changed", { visible: true });
  await reply({ ...data, session: { id: "b", name: "Updated" } });
  assert.equal((await counts()).requests, before.requests + 1);
  assert.equal(await page.innerText("#project"), "Updated");
  await page.click("#pause");
  await emit("collaboration.changed");
  await reply({ ...data, session: { id: "b", name: "Paused" } });
  assert.equal(await page.innerText("#project"), "Paused");
  await page.click("#pause");

  await page.evaluate(() => (document.documentElement.dataset.motion = "reduce"));
  const reduced = await counts();
  await page.waitForTimeout(250);
  assert.equal((await counts()).paints, reduced.paints, "host motion policy stops live frames");
  await emit("collaboration.changed");
  await reply({ ...data, session: { id: "b", name: "Reduced motion" } });
  assert.equal(await page.innerText("#project"), "Reduced motion");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => delete document.documentElement.dataset.motion);
  const osReduced = await counts();
  await page.waitForTimeout(250);
  assert.equal((await counts()).paints, osReduced.paints, "OS motion policy stops live frames");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.waitForFunction(
    (paints) => Reflect.get(window, "counts").paints > paints,
    osReduced.paints,
  );

  await page.click("#toggle");
  assert.equal(await page.innerText("#mode"), "演示模式");
  for (const [width, height] of [
    [335, 690],
    [1024, 576],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight,
      ),
    );
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
