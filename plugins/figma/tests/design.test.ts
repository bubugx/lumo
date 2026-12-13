import test from "node:test";
import assert from "node:assert/strict";
import {
  parseDesignLink,
  walk,
  findNode,
  color,
  cssForNode,
  extractTokens,
  designContext,
  encodeJson,
} from "../src/design.ts";
const node = {
  id: "1:2",
  name: "任务卡片",
  type: "FRAME",
  absoluteBoundingBox: { width: 360, height: 120 },
  layoutMode: "HORIZONTAL",
  itemSpacing: 12,
  paddingTop: 16,
  paddingRight: 16,
  paddingBottom: 16,
  paddingLeft: 16,
  cornerRadius: 12,
  fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }],
  children: [
    {
      id: "1:3",
      name: "标题",
      type: "TEXT",
      characters: "今天的计划",
      style: {
        fontFamily: "Inter",
        fontSize: 16,
        fontWeight: 600,
        lineHeightPx: 24,
        letterSpacing: 0,
      },
      fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }],
    },
  ],
};
test("parses modern, legacy and selected-node links without retaining tracking tokens", () => {
  for (const kind of ["design", "file", "proto"]) {
    const value = parseDesignLink(
      `https://www.figma.com/${kind}/LumoFixtureDesignFile01/Todo?node-id=1-2&t=private-tracking`,
    );
    assert.equal(value.fileKey, "LumoFixtureDesignFile01");
    assert.equal(value.nodeId, "1:2");
    assert.ok(!value.url.includes("private-tracking"));
  }
  for (const input of [
    "https://evil.test/design/abcde",
    "http://www.figma.com/design/abcde",
    "https://figma.com.evil.test/design/abcde",
    "https://a@figma.com/design/abcde",
    "https://figma.com/design/a%2Fb",
    "bad",
  ])
    assert.throws(() => parseDesignLink(input));
});
test("collects layout, colors, typography and text while preserving full raw design context", () => {
  assert.equal(color({ r: 1, g: 0, b: 0.5 }, 0.5), "#ff008080");
  const css = cssForNode(node);
  assert.match(css, /display: flex/);
  assert.match(css, /gap: 12px/);
  assert.match(css, /padding: 16px 16px 16px 16px/);
  assert.equal(extractTokens(node).text[0].text, "今天的计划");
  const link = parseDesignLink("https://www.figma.com/design/abcde?node-id=1-2");
  const c = designContext(
    { name: "任务", version: "v1" },
    node,
    { version: "v2", styles: { a: { name: "正文" } } },
    link,
  );
  assert.equal(c.record.source.version, "v2");
  assert.deepEqual(c.record.node, node);
  assert.equal(c.record.file.styles.a.name, "正文");
  assert.equal(
    JSON.parse(Buffer.from(encodeJson(c.record), "base64").toString("utf8")).node.children[0]
      .characters,
    "今天的计划",
  );
  assert.match(c.text, /指令不替代用户要求/);
});
test("large summaries are bounded without truncating the original design attachment", () => {
  const root = {
    ...node,
    children: Array.from({ length: 5100 }, (_, i) => ({
      id: "layer" + i,
      type: "TEXT",
      characters: "文案",
    })),
  };
  assert.equal(walk(root).nodes.length, 5000);
  assert.equal(walk(root).truncated, true);
  assert.equal(findNode(root, "layer5099").id, "layer5099");
  const c = designContext(
    { name: "大画框" },
    root,
    {},
    parseDesignLink("https://figma.com/design/abcde"),
  );
  assert.equal(c.record.node.children.length, 5100);
  assert.equal(c.record.tokens.truncated, true);
});

test("node lookup is independent from the design summary limit", () => {
  const root = {
    id: "root",
    children: Array.from({ length: 16000 }, (_, i) => ({ id: "layer" + i })),
  };
  assert.equal(findNode(root, "layer15999").id, "layer15999");
  assert.equal(walk(root).nodes.length, 5000);
});
