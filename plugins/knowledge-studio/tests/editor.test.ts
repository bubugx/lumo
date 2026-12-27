import { test, after } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
const dom = new JSDOM('<!doctype html><div id="root"></div>', {
  pretendToBeVisual: true,
  url: "https://lumo.invalid",
});
for (const key of [
  "window",
  "document",
  "MutationObserver",
  "HTMLElement",
  "HTMLFormElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "DocumentFragment",
  "Element",
  "Node",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
])
  globalThis[key] =
    typeof dom.window[key] === "function" &&
    ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"].includes(key)
      ? dom.window[key].bind(dom.window)
      : dom.window[key];
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const { build } = await import("esbuild");
const { mkdtemp, rm } = await import("node:fs/promises");
const { resolve } = await import("node:path");
const folder = await mkdtemp(resolve(".editor-test-"));
after(async () => {
  dom.window.close();
  await rm(folder, { recursive: true, force: true });
});
const output = resolve(folder, "editor.mjs");
await build({
  entryPoints: ["src/editor.ts"],
  bundle: true,
  jsx: "automatic",
  platform: "node",
  format: "esm",
  packages: "external",
  alias: {
    "@lumo/document-editor": resolve("../../packages/document-editor/src/index.tsx"),
    "@lumo/i18n": resolve("../../packages/i18n/index.ts"),
    "@lumo/ui": resolve("../../packages/ui"),
  },
  outfile: output,
});
window.lumo = { invoke: async <T>() => ({ roles: [], profiles: [] }) as T, on: () => () => {} };
const { renderMarkdown, createMarkdownEditor } = await import(pathToFileURL(output).href);

test("Markdown preview supports GFM and removes executable content", () => {
  const html = renderMarkdown(
    '# 标题\n\n**重点**\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n<script>alert(1)</script><img src=x onerror=alert(2)><a href="javascript:alert(3)">危险链接</a>',
  );
  assert.match(html, /<h1>标题/);
  assert.match(html, /<strong>重点/);
  assert.match(html, /<table>/);
  assert.doesNotMatch(html, /<script|<img|onerror|href="javascript:/);
});
test("legacy Markdown imports into rich JSON and survives reopening", async () => {
  const root = document.querySelector("#root");
  const editor = createMarkdownEditor({
    parent: root,
    value: "# Hello\n\n**重点**",
    onChange: () => {},
    onSave: () => {},
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(root.querySelector(".tiptap h1").textContent, "Hello");
  assert.equal(root.querySelector(".tiptap strong").textContent, "重点");
  const savedDocument = editor.getDocument();
  assert.equal(savedDocument.content[0].type, "heading");
  editor.destroy();
  const reopened = createMarkdownEditor({
    parent: root,
    value: "old text",
    document: savedDocument,
    onChange: () => {},
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(reopened.getDocument(), savedDocument);
  assert.match(reopened.getValue(), /\*\*重点\*\*/);
  reopened.destroy();
});
