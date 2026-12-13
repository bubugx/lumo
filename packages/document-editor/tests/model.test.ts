import test from "node:test";
import assert from "node:assert/strict";
import { Schema } from "@tiptap/pm/model";
import {
  plainText,
  moveDocumentBlock,
  documentIndex,
  selectedAnchor,
  safeUrl,
} from "../src/model.ts";
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    roleMention: { group: "inline", inline: true, atom: true, attrs: { id: {}, label: {} } },
    text: { group: "inline" },
  },
  marks: { bold: {} },
});
test("reorder keeps rich marks and media without mutating saved JSON", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "重要", marks: [{ type: "bold" }] }] },
      { type: "media", attrs: { assetId: "a".repeat(64), mime: "video/mp4" } },
    ],
  };
  const moved = moveDocumentBlock(doc, 0, 1);
  assert.deepEqual(moved.content, [doc.content[1], doc.content[0]]);
  assert.equal(doc.content[0].type, "paragraph");
  assert.throws(() => moveDocumentBlock(doc, -1, 1));
  assert.throws(() => moveDocumentBlock(doc, 0, 3));
});
test("UTF16 index includes atomic role and emoji without shifting anchors", () => {
  const json = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "😀请" },
          { type: "roleMention", attrs: { id: "r", label: "设计😀师" } },
          { type: "text", text: "复核" },
        ],
      },
    ],
  };
  const doc = schema.nodeFromJSON(json),
    { text, positions } = documentIndex(doc);
  assert.equal(text, plainText(json));
  assert.equal(positions.length, text.length);
  const n = text.indexOf("复核");
  assert.deepEqual(selectedAnchor(doc, positions[n], positions[n + 1] + 1), {
    from: n,
    to: n + 2,
    quote: "复核",
  });
});
test("links reject scripts/data and allow normal links", () => {
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(safeUrl("data:text/html,bad", true), null);
  assert.equal(safeUrl("mailto:a@b.com", true), null);
  assert.equal(safeUrl("https://example.com/a"), "https://example.com/a");
});
