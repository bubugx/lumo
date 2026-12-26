// Run after `pnpm build`: node tests/browser-smoke.mjs
import { chromium } from "playwright";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = new URL("../", import.meta.url);
const out = process.env.LUMO_KNOWLEDGE_QA_OUTPUT
  ? pathToFileURL(resolve(process.env.LUMO_KNOWLEDGE_QA_OUTPUT) + sep)
  : new URL("../../work/deploy/knowledge-notes-2026-11-15/", root);
mkdirSync(out, { recursive: true });
const panel = readFileSync(new URL("panel.html", root), "utf8").replaceAll(
  "<style",
  '<style nonce="ui-style"',
);
const script = readFileSync(new URL("index.js", root), "utf8");
const browser = await chromium.launch({
  channel: "chrome",
  headless: true,
  args: ["--window-size=1440,960"],
});
const page = await browser.newPage({
  viewport: { width: 1440, height: 960 },
  screen: { width: 1440, height: 960 },
});
try {
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bootstrap = `window.lumo={invoke:async(method,args)=>{if(method==='knowledge.list')return [];if(method==='storage.get')return null;if(method==='editor.context')return {roles:[],profiles:[]};return null;},on:()=>{}};`;
  const html = `<!doctype html><html lang="zh-CN" data-lumo-plugin="lumo.knowledge-studio"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'nonce-ui-script';style-src 'nonce-ui-style';img-src data:;form-action 'none'"><style nonce="ui-style">:root{--surface:#fff;--soft:#f7f7f7;--text:#292929;--muted:#818181;--border:#e5e5e5;--accent:#606060;--on-accent:#fff}</style></head><body>${panel}<script nonce="ui-script">${bootstrap}${script.replaceAll("</script", "<\\/script")}</script></body></html>`;
  async function openPlugin(target) {
    const origin = "http://127.0.0.1/knowledge-smoke";
    await target.route(origin, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><iframe title="plugin" sandbox="allow-scripts allow-forms" style="width:100%;height:100%;border:0"></iframe><style>html,body{height:100%;margin:0}</style>',
      }),
    );
    await target.goto(origin);
    await target.locator("iframe").evaluate((frame, html) => (frame.srcdoc = html), html);
    return target.frameLocator("iframe");
  }
  const f = await openPlugin(page);
  await f.getByRole("textbox", { name: "检索知识", exact: true }).focus();
  const queryStyle = await f.locator("#query").evaluate((input) => ({
    border: getComputedStyle(input).borderWidth,
    shadow: getComputedStyle(input).boxShadow,
    outline: getComputedStyle(input).outlineStyle,
    appearance: getComputedStyle(input).appearance,
  }));
  assert.equal(queryStyle.border, "0px");
  assert.equal(queryStyle.shadow, "none");
  assert.equal(queryStyle.outline, "none");
  assert.equal(queryStyle.appearance, "none");
  await page.screenshot({ path: fileURLToPath(new URL("knowledge-search-focused.png", out)) });
  const navAlignment = await f.locator(".nav").evaluate((nav) =>
    [...nav.querySelectorAll(":scope > button")].map((button) => ({
      icon: button.querySelector("svg").getBoundingClientRect().left,
      text: button.querySelector("span").getBoundingClientRect().left,
    })),
  );
  assert.equal(navAlignment[0].icon, navAlignment[1].icon);
  assert.equal(navAlignment[0].text, navAlignment[1].text);
  await f.locator("[data-nav=notes]").click();
  const notesGeometry = () =>
    f.locator("#content").evaluate((content) => {
      const toolbar = content.querySelector(".section-label").getBoundingClientRect(),
        header = document.querySelector(".top").getBoundingClientRect();
      return {
        topGap: toolbar.top - header.bottom,
        newButtons: [...content.querySelectorAll("button")].filter((b) =>
          b.textContent.includes("新建笔记"),
        ).length,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
  const notesDesktop = await notesGeometry();
  assert.equal(notesDesktop.topGap, 16);
  assert.equal(notesDesktop.newButtons, 1);
  assert.equal(notesDesktop.overflow, false);
  await page.screenshot({ path: fileURLToPath(new URL("notes-empty-desktop.png", out)) });
  await f.locator("#new-note").click();
  await f.locator("#note-title").fill("设计排查笔记");
  await f.locator("[contenteditable=true]").fill("## 笔记\n\n验证编辑、选择和按钮。");
  const editor = f.locator("[contenteditable=true]");
  await editor.press("Shift+ArrowLeft");
  const beforeSwitch = await editor.evaluate((node) => {
    window.noteEditorBeforeLanguageChange = node;
    return { text: node.textContent, selected: window.getSelection().toString() };
  });
  assert.ok(beforeSwitch.selected.length > 0);
  await f.locator("html").evaluate((node) => {
    node.lang = "en";
    window.dispatchEvent(new Event("lumo:language-change"));
  });
  await f.getByRole("button", { name: "Save", exact: true }).waitFor();
  await f.getByRole("button", { name: "Bold", exact: true }).waitFor();
  await f.getByRole("textbox", { name: "Note title", exact: true }).waitFor();
  assert.deepEqual(
    await editor.evaluate((node) => ({
      text: node.textContent,
      selected: window.getSelection().toString(),
      same: node === window.noteEditorBeforeLanguageChange,
    })),
    { ...beforeSwitch, same: true },
  );
  assert.equal(await f.locator("#note-title").inputValue(), "设计排查笔记");
  await page.screenshot({ path: fileURLToPath(new URL("knowledge-editor-en.png", out)) });
  await f.locator("html").evaluate((node) => {
    node.lang = "zh-CN";
    window.dispatchEvent(new Event("lumo:language-change"));
    window.getSelection().collapseToEnd();
  });
  await f.getByRole("button", { name: "保存", exact: true }).waitFor();
  await f.locator("[aria-label=加粗]").click();
  await f.locator("#send-note").click();
  await f.locator(".lumo-message").filter({ hasText: "已添加" }).waitFor();
  await f.locator("#save-note").click();
  await f.locator("#save-status").filter({ hasText: "已保存" }).waitFor();
  await f.locator("#back-notes").click();
  await f.locator("[data-note]").waitFor();
  assert.equal(await f.locator(".lumo-empty").count(), 0);
  assert.equal((await notesGeometry()).topGap, 16);
  await page.screenshot({ path: fileURLToPath(new URL("notes-list-desktop.png", out)) });
  await f.locator("[data-note]").click();
  await f.locator("#note-title").waitFor();
  assert.equal(await f.locator("#note-title").inputValue(), "设计排查笔记");
  await f.locator("[contenteditable=true]").fill("修改后的笔记");
  await f.locator("#back-notes").click();
  await f.locator(".lumo-confirm").waitFor();
  await f.locator(".lumo-confirm button").filter({ hasText: "取消" }).click();
  const geometry = () =>
    f.locator("#save-note").evaluate((button) => {
      const r = button.getBoundingClientRect();
      return {
        bottom: r.bottom,
        viewport: innerHeight,
        hit: button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
  const desktop = await geometry();
  assert.ok(desktop.hit && desktop.bottom <= desktop.viewport && !desktop.overflow);
  const styles = await f.locator("[contenteditable=true]").evaluate((el) => ({
    display: getComputedStyle(el.closest(".lumo-document-editor")).display,
    chromeSelection: getComputedStyle(document.querySelector(".nav")).userSelect,
    contentSelection: getComputedStyle(el).userSelect,
    titleOutline: getComputedStyle(document.querySelector("#note-title")).outlineStyle,
    nonce: [...document.querySelectorAll("style")]
      .filter((s) => s.textContent.includes(".lumo-document-editor"))
      .map((s) => s.nonce),
  }));
  assert.notEqual(styles.display, "none");
  assert.equal(styles.chromeSelection, "none");
  assert.equal(styles.contentSelection, "text");
  assert.equal(styles.titleOutline, "none");
  assert.ok(styles.nonce.every((n) => n === "ui-style"));
  await page.screenshot({ path: fileURLToPath(new URL("knowledge-chromium.png", out)) });
  await f.locator("html").evaluate((el) => {
    for (const [key, value] of Object.entries({
      surface: "#202124",
      soft: "#292b30",
      text: "#eeeeee",
      muted: "#a3a6ac",
      border: "#3a3d42",
      accent: "#a1b7aa",
      "on-accent": "#17231d",
    }))
      el.style.setProperty("--" + key, value);
    el.style.colorScheme = "dark";
  });
  await page.screenshot({ path: fileURLToPath(new URL("knowledge-dark.png", out)) });
  await f.locator("#back-notes").click();
  await f.locator(".lumo-confirm button").filter({ hasText: "放弃" }).click();
  await f.locator("#new-note").waitFor();
  await f.locator("#add").click();
  await f.locator("#import-name").fill("资料");
  await f.locator("#submit-import").click();
  await f.locator("dialog .lumo-message").filter({ hasText: "请先选择" }).waitFor();
  await f.locator("#cancel-import").click();
  await f.locator("#new-note").click();
  await f.locator("#note-title").fill("设计排查笔记");
  await f.locator("[contenteditable=true]").fill("## 笔记\n\n验证编辑、选择和按钮。");
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await geometry();
  assert.ok(mobile.hit && mobile.bottom <= mobile.viewport && !mobile.overflow);
  await page.screenshot({ path: fileURLToPath(new URL("knowledge-mobile.png", out)) });
  await f
    .locator(".lumo-message-close")
    .evaluateAll((items) => items.forEach((item) => item.click()));
  await f.locator("html").evaluate((node) => {
    node.lang = "en";
    window.dispatchEvent(new Event("lumo:language-change"));
  });
  await f.getByRole("button", { name: "Save", exact: true }).waitFor();
  const narrowEnglish = await geometry();
  assert.ok(
    narrowEnglish.hit && narrowEnglish.bottom <= narrowEnglish.viewport && !narrowEnglish.overflow,
  );
  await page.screenshot({ path: fileURLToPath(new URL("knowledge-editor-en-narrow.png", out)) });
  assert.deepEqual(errors, []);
  const narrow = await browser.newPage({ viewport: { width: 390, height: 844 } });
  narrow.on("pageerror", (error) => errors.push(error.message));
  const nf = await openPlugin(narrow);
  await nf.locator("[data-nav=notes]").click();
  await nf.locator("#new-note").waitFor();
  const notesMobile = await nf.locator("#content").evaluate((content) => ({
    topGap:
      content.querySelector(".section-label").getBoundingClientRect().top -
      document.querySelector(".top").getBoundingClientRect().bottom,
    newButtons: [...content.querySelectorAll("button")].filter((b) =>
      b.textContent.includes("新建笔记"),
    ).length,
    overflow: document.documentElement.scrollWidth > innerWidth,
  }));
  assert.equal(notesMobile.topGap, 12);
  assert.equal(notesMobile.newButtons, 1);
  assert.equal(notesMobile.overflow, false);
  await narrow.screenshot({ path: fileURLToPath(new URL("notes-empty-mobile.png", out)) });
  await narrow.close();
  assert.deepEqual(errors, []);
  const report = {
    browser: "Chromium",
    notesDesktop,
    notesMobile,
    queryStyle,
    navAlignment,
    desktop,
    mobile,
    narrowEnglish,
    styles,
    errors,
  };
  writeFileSync(new URL("browser-results.json", out), JSON.stringify(report, null, 2));
  console.log(report);
} catch (error) {
  await page.screenshot({ path: fileURLToPath(new URL("failure.png", out)) }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
