import test from "node:test";
import assert from "node:assert/strict";
import { Schema } from "@tiptap/pm/model";
import { documentIndex, selectedAnchor } from "../src/anchors.ts";
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    heading: { group: "block", content: "inline*" },
    hardBreak: { group: "inline", inline: true },
    bulletList: { group: "block", content: "listItem+" },
    listItem: { content: "paragraph+" },
    text: { group: "inline" },
  },
});
test("nested blocks and emoji preserve UTF-16 positions used by host", () => {
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      { type: "heading", content: [{ type: "text", text: "目标" }] },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [{ type: "text", text: "😀必须支持登录" }] }],
          },
        ],
      },
      { type: "paragraph", content: [{ type: "text", text: "结束" }] },
    ],
  });
  const { text, positions } = documentIndex(doc);
  assert.equal(text, "目标\n😀必须支持登录\n结束\n");
  const start = text.indexOf("必须");
  const anchor = selectedAnchor(doc, positions[start], positions[start + 6 - 1] + 1);
  assert.deepEqual(anchor, { from: start, to: start + 6, quote: "必须支持登录" });
  assert.equal(selectedAnchor(doc, 1, 1), null);
});
