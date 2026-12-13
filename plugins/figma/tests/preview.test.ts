import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectDesign } from "../src/preview.ts";
import { exportSvg, importFile } from "../src/formats.ts";
import { textLines } from "../src/text-layout.ts";
import { emptyDocument, baseNode } from "../src/document.ts";

test("new containers are transparent and text has a readable default", () => {
  assert.equal(baseNode("FRAME").fill, "none");
  assert.equal(baseNode("GROUP").fill, "none");
  assert.equal(baseNode("TEXT").fill, "#20243B");
});
test("multiline text wraps at node width and keeps explicit newlines", () => {
  const lines = textLines({ ...baseNode("TEXT"), width: 40, fontSize: 20, text: "中文设计\n标题" });
  assert.ok(lines.length >= 3);
  assert.equal(lines.join(""), "中文设计标题");
});
test("text layout refreshes after editing the same node", () => {
  const node = { ...baseNode("TEXT"), width: 200, fontSize: 20, text: "中文设计" };
  assert.equal(textLines(node).length, 1);
  node.width = 22;
  assert.equal(textLines(node).length, 4);
  node.text = "标题";
  assert.equal(textLines(node).join(""), "标题");
  node.fontSize = 10;
  assert.equal(textLines(node).length, 1);
});
test("preview inspection points to overflowing and overlapping text", () => {
  const doc = emptyDocument("QA");
  const page = doc.pageIds[0];
  doc.nodes.frame = {
    ...baseNode("FRAME"),
    id: "frame",
    parentId: page,
    width: 100,
    height: 100,
    clip: true,
    children: ["a", "b", "c"],
  };
  doc.nodes[page].children = ["frame"];
  doc.nodes.a = {
    ...baseNode("TEXT"),
    id: "a",
    name: "长文本",
    parentId: "frame",
    width: 50,
    height: 12,
    fontSize: 20,
    text: "需要多行显示的正文",
  };
  doc.nodes.b = {
    ...baseNode("TEXT"),
    id: "b",
    parentId: "frame",
    width: 50,
    height: 20,
    fontSize: 20,
    text: "标题",
  };
  doc.nodes.c = {
    ...baseNode("RECTANGLE"),
    id: "c",
    parentId: "frame",
    x: 90,
    y: 0,
    width: 50,
    height: 20,
  };
  const result = inspectDesign(doc, page);
  assert.ok(result.issues.some((i) => i.code === "text_overflow" && i.nodeId === "a"));
  assert.ok(result.issues.some((i) => i.code === "text_overlap"));
  assert.ok(result.issues.some((i) => i.code === "clipped_child" && i.nodeId === "c"));
});

test("a narrow ledger preview preserves the long title and aligns amounts at the end of each row", async () => {
  const doc = emptyDocument("Narrow ledger");
  const page = doc.nodes[doc.pageIds[0]];
  const add = (parent, type, properties) => {
    const node = baseNode(type, parent.id, properties);
    doc.nodes[node.id] = node;
    parent.children.push(node.id);
    return node;
  };

  const frame = add(page, "FRAME", { width: 390, height: 240, clip: true });
  const records = [
    ["项目报酬（跨境产品可用性联合测试与验收）", "+¥8,800.00"],
    ["住房及物业合并扣款", "−¥2,168.50"],
    ["交通及出差", "−¥282.00"],
  ];
  const titleNodes = [];

  for (const [index, [title, amount]] of records.entries()) {
    const row = add(frame, "FRAME", { x: 16, y: index * 76, width: 358, height: 72 });
    const baseline = 12;
    titleNodes.push(
      add(row, "TEXT", {
        x: 16,
        y: baseline,
        width: 192,
        height: 36,
        fontSize: 14,
        text: title,
      }),
    );
    add(row, "TEXT", {
      x: 232,
      y: baseline,
      width: 110,
      height: 18,
      fontSize: 14,
      text: amount,
      textAlign: "right",
    });
    add(row, "TEXT", {
      x: 16,
      y: 51,
      width: 192,
      height: 16,
      fontSize: 12,
      text: "11月16日",
    });
  }

  const imported = await importFile(new File([JSON.stringify(doc)], "narrow-ledger.design"));
  assert.deepEqual(inspectDesign(imported, frame.id).issues, []);
  const title = imported.nodes[titleNodes[0].id];
  assert.equal(textLines(title).length, 2);
  assert.equal(textLines(title).join(""), records[0][0]);

  const svg = exportSvg(imported);
  const amountLabels = [
    ...svg.matchAll(
      /translate\(232 12\)[^>]*><text[^>]*><tspan x="110" text-anchor="end" y="14">([^<]+)<\/tspan>/g,
    ),
  ].map((match) => match[1]);
  assert.deepEqual(
    amountLabels,
    records.map(([, amount]) => amount),
  );

  title.height = 14;
  assert.ok(
    inspectDesign(imported, frame.id).issues.some(
      (issue) => issue.code === "text_overflow" && issue.nodeId === title.id,
    ),
  );
});
