/* eslint-disable no-restricted-syntax -- This fixture drives the production plugin bundle in a browser. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { strToU8, zipSync } from "fflate";
import less from "less";
import { baseNode, emptyDocument } from "../src/document.ts";

const output = resolve(process.env.LUMO_DESIGN_LANGUAGE_QA || "work/design-language-qa");
const engine = process.env.LUMO_DESIGN_LANGUAGE_BROWSER === "webkit" ? "webkit" : "chromium";
const { chromium, webkit } = process.env.LUMO_QA_PLAYWRIGHT
  ? await import(pathToFileURL(resolve(process.env.LUMO_QA_PLAYWRIGHT)).href)
  : await import("playwright");
const themeFile = fileURLToPath(new URL("../../../apps/desktop/src/theme.less", import.meta.url));
const { css: themeCss } = await less.render(await readFile(themeFile, "utf8"), {
  filename: themeFile,
});
const [panel, bundle] = await Promise.all([
  readFile(new URL("../panel.html", import.meta.url), "utf8"),
  readFile(new URL("../index.js", import.meta.url), "utf8"),
]);
await mkdir(output, { recursive: true });

const project = emptyDocument("产品样例");
const pageNode = project.nodes[project.pageIds[0]];
const frameNode = baseNode("FRAME", pageNode.id, {
  name: "试用首页",
  x: 60,
  y: 50,
  width: 680,
  height: 680,
  fill: "#ffffff",
  radius: 20,
});
const textNode = baseNode("TEXT", frameNode.id, {
  name: "用户标题",
  text: "Design together.",
  x: 64,
  y: 150,
  width: 520,
  height: 90,
  fontSize: 56,
  fontWeight: 650,
  fontFamily: "Inter",
});
const shapeNode = baseNode("RECTANGLE", frameNode.id, {
  name: "背景图块",
  x: 64,
  y: 285,
  width: 550,
  height: 280,
  fill: "#dfe4ff",
  radius: 24,
});
pageNode.children.push(frameNode.id);
frameNode.children.push(textNode.id, shapeNode.id);
for (const node of [frameNode, textNode, shapeNode]) project.nodes[node.id] = node;
project.tokens = [
  { name: "color.brand", type: "color", value: "#5267df" },
  { name: "space.base", type: "dimension", value: 8 },
];

const server = createServer((request, response) => {
  if (request.url === "/plugin.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(bundle);
    return;
  }
  const url = new URL(request.url, "http://localhost");
  const locale = url.pathname === "/en" ? "en" : "zh-CN";
  const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(
    `<!doctype html><html lang="${locale}" data-lumo-plugin data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeCss}</style></head><body>${panel}<script src="/plugin.js"></script></body></html>`,
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

const copy = {
  "zh-CN": {
    home: "把想法放上画布。",
    create: "新建设计项目",
    projectName: "项目名称",
    defaultName: "未命名设计",
    cancel: "取消",
    open: "打开设计稿",
    left: "显示或隐藏图层面板",
    right: "显示或隐藏属性面板",
    layers: "图层",
    assets: "资源",
    star: "星形",
    tokens: "设计系统",
    applyStyle: "应用样式",
    name: "图层名称",
    canvas: "设计画布",
    hide: "隐藏",
    export: "导出设计稿",
    area: "图片导出范围",
    exportSelection: /所选区域/,
    import: "导入到 Design",
    importLink: "导入 Figma 链接",
    noSketchPages: "Sketch 文件没有可导入页面",
    conflict: /设计版本冲突/,
    loadLatest: "读取最新版本",
  },
  en: {
    home: "Bring your ideas to life.",
    create: "New design project",
    projectName: "Project name",
    defaultName: "Untitled design",
    cancel: "Cancel",
    open: "Open design",
    left: "Toggle layers panel",
    right: "Toggle properties panel",
    layers: "Layers",
    assets: "Assets",
    star: "Star",
    tokens: "Design system",
    applyStyle: "Apply style",
    name: "Layer name",
    canvas: "Design canvas",
    hide: "Hide",
    export: "Export design",
    area: "Image export area",
    exportSelection: /Selection/,
    import: "Import to Design",
    importLink: "Import Figma link",
    noSketchPages: "The Sketch file has no pages to import.",
    conflict: /Design revision conflict/,
    loadLatest: "Load latest version",
  },
};
const captures = [];

async function switchLanguage(page, locale) {
  await page.evaluate((language) => {
    document.documentElement.lang = language;
    window.dispatchEvent(new Event("lumo:language-change"));
  }, locale);
}

function button(context, name) {
  return context.getByRole("button", { name, exact: true });
}

async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.evaluate(() => {
    const studio = document.querySelector(".design-studio");
    const dialog = document.querySelector('[role="dialog"]');
    const header = document.querySelector(".studio-header");
    const inspector = document.querySelector(".inspector");
    const tabs = document.querySelector(".sidebar-tabs");
    const tabButtons = [...(tabs?.querySelectorAll("button") ?? [])];
    return [document.documentElement, studio, header, dialog, inspector, tabs, ...tabButtons]
      .filter((node) => node && node.scrollWidth > node.clientWidth + 1)
      .map((node) => node.className || node.tagName);
  });
  await page.screenshot({ path: resolve(output, `${name}.png`), animations: "disabled" });
  assert.deepEqual(overflow, [], `Horizontal overflow in ${name}`);
  captures.push(name);
}

let browser;
try {
  browser = await (engine === "webkit"
    ? webkit.launch({ headless: true })
    : chromium.launch({ channel: "chrome", headless: true }));
  for (const locale of Object.keys(copy)) {
    const lang = copy[locale];
    const alternate = locale === "en" ? "zh-CN" : "en";
    const other = copy[alternate];
    for (const width of [1240, 760, 400]) {
      const theme = width === 760 ? "dark" : "light";
      const view = `${locale}-${theme}-${width}`;
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(5000);
      await page.addInitScript((documentFixture) => {
        window.lumo = {
          on: () => () => {},
          invoke: async (method) => {
            switch (method) {
              case "design.list":
                return [
                  {
                    id: documentFixture.id,
                    name: documentFixture.name,
                    revision: 2,
                    pageCount: 1,
                    updatedAt: "2026-12-26",
                  },
                ];
              case "design.get":
                return structuredClone(documentFixture);
              case "design.apply":
                throw Error(
                  document.documentElement.lang === "en"
                    ? "Design revision conflict: the current revision is 17. Load the latest version before editing. Your change was not saved."
                    : "设计版本冲突：当前为 17，请重新读取后编辑。你的操作尚未写入。",
                );
              case "figma.status":
                return { connected: false };
              case "artifact.read":
              case "designReference.read":
              case "resource.read":
                return null;
              default:
                throw Error(`Unexpected test bridge call: ${method}`);
            }
          },
        };
      }, project);
      await page.goto(`http://127.0.0.1:${server.address().port}/${locale}?theme=${theme}`, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      await page.getByRole("heading", { name: lang.home, exact: true }).waitFor();
      await button(page, `${lang.open} ${project.name}`).waitFor();
      await capture(page, `${view}-projects`);

      await button(page, lang.create).click();
      const newProject = page.getByRole("dialog", { name: lang.create, exact: true });
      const projectName = newProject.getByRole("textbox", { name: lang.projectName, exact: true });
      assert.equal(await projectName.inputValue(), lang.defaultName);
      await switchLanguage(page, alternate);
      const otherDialog = page.getByRole("dialog", { name: other.create, exact: true });
      const otherProjectName = otherDialog.getByRole("textbox", {
        name: other.projectName,
        exact: true,
      });
      assert.equal(await otherProjectName.inputValue(), other.defaultName);
      const draftProjectName = "已经输入的设计名称";
      await otherProjectName.fill(draftProjectName);
      await switchLanguage(page, locale);
      assert.equal(await projectName.inputValue(), draftProjectName);
      await capture(page, `${view}-new-project`);
      await button(newProject, lang.cancel).click();

      if (width === 1240) {
        await page
          .getByRole("button", {
            name: locale === "en" ? /Import an existing design/ : /导入已有设计/,
          })
          .click();
        const importDialog = page.getByRole("dialog", { name: lang.import, exact: true });
        await capture(page, `${view}-import`);
        await page.locator('input[type=file][accept*=".sketch"]').setInputFiles({
          name: "empty.sketch",
          mimeType: "application/zip",
          buffer: Buffer.from(zipSync({ "document.tson": strToU8('{"pages":[]}') })),
        });
        await importDialog.getByText(lang.noSketchPages, { exact: true }).waitFor();
        await button(importDialog, lang.importLink).click();
        const figmaImport = page.getByRole("dialog", { name: lang.importLink, exact: true });
        await figmaImport.waitFor();
        await capture(page, `${view}-figma-import`);
        await button(figmaImport, lang.cancel).click();
      }

      await button(page, `${lang.open} ${project.name}`).click();
      const canvas = page.locator(".design-canvas");
      await canvas.waitFor();
      if (width <= 960) {
        await button(page, lang.left).click();
        await button(page, lang.right).click();
      }
      await button(page, textNode.name).click();
      const layerName = page.getByRole("textbox", { name: lang.name, exact: true });
      assert.equal(await layerName.inputValue(), textNode.name);
      const draftLayerName = "未保存的图层名称";
      await layerName.fill(draftLayerName);
      const canvasState = await canvas.evaluate((element) => {
        window.__previousCanvas = element;
        return element.querySelector(".scene-svg > g").getAttribute("transform");
      });
      await switchLanguage(page, alternate);
      const otherLayerName = page.getByRole("textbox", { name: other.name, exact: true });
      assert.equal(await otherLayerName.inputValue(), draftLayerName);
      assert.equal(await canvas.getAttribute("aria-label"), other.canvas);
      assert.equal(await canvas.evaluate((element) => window.__previousCanvas === element), true);
      assert.equal(
        await canvas.evaluate((element) =>
          element.querySelector(".scene-svg > g").getAttribute("transform"),
        ),
        canvasState,
      );
      await button(page, `${other.hide} ${textNode.name}`).waitFor();
      await otherLayerName.press("Escape");
      await switchLanguage(page, locale);
      await button(page, `${lang.hide} ${textNode.name}`).waitFor();
      assert.equal(await layerName.inputValue(), textNode.name);
      await capture(page, `${view}-editor`);

      await button(page, lang.assets).click();
      await button(page, lang.star).waitFor();
      await switchLanguage(page, alternate);
      await button(page, other.star).waitFor();
      assert.equal(await button(page, lang.star).count(), 0);
      await switchLanguage(page, locale);
      await button(page, lang.star).waitFor();
      await capture(page, `${view}-assets`);

      await button(page, lang.tokens).click();
      await button(page, `${lang.applyStyle} color.brand`).waitFor();
      await capture(page, `${view}-design-system`);

      await button(page, lang.export).click();
      const exportDialog = page.getByRole("dialog", { name: lang.export, exact: true });
      const area = exportDialog.getByRole("combobox", { name: lang.area, exact: true });
      await area.click();
      await page.getByRole("option", { name: lang.exportSelection }).click();
      await switchLanguage(page, alternate);
      assert.match(
        await page
          .getByRole("dialog", { name: other.export, exact: true })
          .getByRole("combobox", { name: other.area, exact: true })
          .innerText(),
        other.exportSelection,
      );
      await switchLanguage(page, locale);
      assert.match(await area.innerText(), lang.exportSelection);
      await capture(page, `${view}-export`);
      await exportDialog.press("Escape");
      await layerName.fill("冲突测试");
      await layerName.press("Enter");
      await page.getByRole("alert").filter({ hasText: lang.conflict }).waitFor();
      await capture(page, `${view}-save-conflict`);
      await button(page, lang.loadLatest).click();
      await page.getByRole("alert").filter({ hasText: lang.conflict }).waitFor({ state: "hidden" });
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
  await writeFile(
    resolve(output, "browser-results.json"),
    JSON.stringify({ engine, browserVersion: browser.version(), passed: true, captures }, null, 2) +
      "\n",
  );
  console.log(`Design language verification took ${captures.length} screenshots in ${engine}.`);
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
}
