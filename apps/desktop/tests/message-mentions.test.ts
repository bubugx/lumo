import { expect, test } from "vitest";
import type { Root, RootContent } from "hast";
import { parseMarkdown } from "../src/lib/markdown-parser";
import { highlightMessageMentions } from "../src/lib/message-mentions";

function nodes(tree: Root | RootContent): RootContent[] {
  return "children" in tree ? tree.children.flatMap((child) => [child, ...nodes(child)]) : [];
}
const tags = (tree: Root) =>
  nodes(tree)
    .filter(
      (node) => node.type === "element" && node.properties.className?.includes("message-mention"),
    )
    .map((node) =>
      nodes(node)
        .map((child) => (child.type === "text" ? child.value : ""))
        .join(""),
    );
const text = (tree: Root) =>
  nodes(tree)
    .flatMap((node) => (node.type === "text" ? [node.value] : []))
    .join("");

test("sent prose highlights multiple references while preserving all visible text", () => {
  const original = parseMarkdown(
    "遵循 @ponytail 的规范，最后使用 @ponytail-review 审查；\n下一行 @impeccable 继续。",
  );
  const tree = highlightMessageMentions(original);
  expect(tags(tree)).toEqual(["@ponytail", "@ponytail-review", "@impeccable"]);
  expect(text(tree)).toBe(text(original));
});

test("known Chinese and spaced reference names keep trailing prose outside the tag", () => {
  const tree = highlightMessageMentions(
    parseMarkdown("参考 @架构 说明进行实现，结合 @架构 并使用 @impeccable进行审查。"),
    ["架构", "架构 说明", "impeccable"],
  );
  expect(tags(tree)).toEqual(["@架构 说明", "@架构", "@impeccable"]);
});

test("email addresses, URLs, scoped packages and literal code remain intact", () => {
  const original = parseMarkdown(
    "user@example.com <https://example.com/@handle> `@literal` @scope/package @@escape @\n\n```text\n@code\n```\n\n[@link](https://example.com)\n\n正常 @reference。",
  );
  const tree = highlightMessageMentions(original);
  expect(tags(tree)).toEqual(["@reference"]);
  expect(text(tree)).toBe(text(original));
});

test("Markdown formatting, lists and tables retain references in prose", () => {
  const tree = highlightMessageMentions(
    parseMarkdown("**@strong** 与 *@em*\n\n- @list\n\n| 引用 |\n| --- |\n| @table |"),
  );
  expect(tags(tree)).toEqual(["@strong", "@em", "@list", "@table"]);
});

test("decorating a user message never mutates the shared tree used by assistant messages", () => {
  const original = parseMarkdown("复用同一段 @ponytail 文本");
  const before = JSON.stringify(original);
  highlightMessageMentions(original);
  expect(JSON.stringify(original)).toBe(before);
  expect(tags(original)).toEqual([]);
});

test("historical and repeated mentions render without reference metadata", () => {
  expect(
    tags(highlightMessageMentions(parseMarkdown("@old-skill、@old-skill，以及 @设计方案。"))),
  ).toEqual(["@old-skill", "@old-skill", "@设计方案"]);
});

test("selected file and directory names can include spaces and path separators", () => {
  const tree = highlightMessageMentions(
    parseMarkdown("查看 @设计 说明.md，使用 @src/，保留 npm 的 @scope/package。"),
    ["设计 说明.md", "src/"],
  );
  expect(tags(tree)).toEqual(["@设计 说明.md", "@src/"]);
});

test("spaced names preserve sentence punctuation and nested at signs", () => {
  const original = parseMarkdown("Read @Design notes.md. Then ask @Ops @East about it.");
  const tree = highlightMessageMentions(original, ["Design notes.md", "Ops @East"]);
  expect(tags(tree)).toEqual(["@Design notes.md", "@Ops @East"]);
  expect(text(tree)).toBe(text(original));
});

test("long names and literal HTML remain text without injected elements", () => {
  const original = parseMarkdown("@" + "long-".repeat(100) + 'name <img src=x onerror="alert(1)">');
  const tree = highlightMessageMentions(original);
  expect(tags(tree)).toHaveLength(1);
  expect(text(tree)).toBe(text(original));
  expect(nodes(tree).some((node) => node.type === "element" && node.tagName === "img")).toBe(false);
});
