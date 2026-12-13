import test from "node:test";
import assert from "node:assert/strict";
import {
  starterDocument,
  baseNode,
  importTokens,
  exportTokens,
  duplicateOperations,
  tokenApplyProps,
} from "../src/document.ts";
import {
  exportFig,
  importFig,
  exportSketch,
  importSketch,
  exportSvg,
  importFile,
  imageExportSize,
} from "../src/formats.ts";
import { pathBlob, blobPath, normalizedPath } from "../src/geometry.ts";
import { zipSync, strToU8, unzipSync } from "fflate";
const fixture = () => {
  const d = starterDocument("互通项目"),
    p = d.nodes[d.pageIds[0]],
    n = baseNode("VECTOR", p.id, {
      name: "矢量三角",
      path: "M 0 0 L 200 0 L 100 100 Z",
      pathWidth: 200,
      pathHeight: 100,
      width: 200,
      height: 100,
      x: 80,
      y: 1000,
      stroke: "#224466",
      strokeWidth: 3,
    });
  d.nodes[n.id] = n;
  p.children.push(n.id);
  return d;
};
test("selected SVG exports only the selected subtree in world coordinates and large PNG output is bounded", () => {
  const doc = starterDocument("Export"),
    page = doc.pageIds[0];
  const frame = baseNode("FRAME", page, {
    id: "large-frame",
    x: 5000,
    y: 8000,
    width: 1280,
    height: 900,
  });
  const text = baseNode("TEXT", frame.id, {
    id: "export-text",
    x: 20,
    y: 30,
    text: "Selected only",
    width: 200,
    height: 30,
  });
  frame.children = [text.id];
  doc.nodes[frame.id] = frame;
  doc.nodes[text.id] = text;
  doc.nodes[page].children.push(frame.id);
  const selected = exportSvg(doc, page, { ids: [frame.id, text.id] });
  assert.match(selected, /viewBox="5000 8000 1280 900"/);
  assert.equal((selected.match(/Selected only/g) || []).length, 1);
  assert.doesNotMatch(selected, /Untitled Studio/);
  assert.deepEqual(imageExportSize(1440, 960), { width: 1440, height: 960, scale: 1 });
  const huge = imageExportSize(24000, 18000);
  assert.ok(huge.width * huge.height <= 16e6 && huge.width <= 8192 && huge.height <= 8192);
  assert.match(
    exportSvg(doc, page, { ids: [frame.id], width: 640, height: 450 }),
    /width="640" height="450" viewBox="5000 8000 1280 900"/,
  );
  assert.throws(() => imageExportSize(0, NaN), /尺寸无效/);
});
for (const [name, write, read] of [
  ["fig", exportFig, importFig],
  ["sketch", exportSketch, importSketch],
] as const)
  test(`${name}: real archive keeps editable hierarchy, text, fills and vectors`, async () => {
    const source = fixture(),
      bytes = await write(source);
    assert.equal(bytes[0], 80);
    const files = unzipSync(bytes);
    assert.ok(name === "fig" ? files["canvas.fig"] : files["document.tson"]);
    const result = await read(bytes, "互通");
    assert.equal(Object.keys(result.nodes).length, Object.keys(source.nodes).length);
    const heading = Object.values(result.nodes).find((n) => n.name === "主标题");
    assert.equal(heading.type, "TEXT");
    assert.equal(heading.text, "让下一个好设计\n从这里开始。");
    assert.equal(heading.fill.slice(0, 7), "#182231");
    const vector = Object.values(result.nodes).find((n) => n.name === "矢量三角");
    assert.equal(vector.type, "VECTOR");
    assert.match(vector.path, /200 0/);
    assert.equal(vector.stroke.slice(0, 7), "#224466");
    for (const n of Object.values(result.nodes))
      for (const c of n.children) assert.equal(result.nodes[c].parentId, n.id);
  });
test("SVG escapes hostile text, clips content and exports editable shapes", () => {
  const d = fixture(),
    text = Object.values(d.nodes).find((n) => n.type === "TEXT");
  text.text = "<script>alert(1)</script>";
  const svg = exportSvg(d);
  assert.ok(svg.includes("&lt;script&gt;"));
  assert.ok(!svg.includes("<script>"));
  assert.match(svg, /<clipPath/);
  assert.match(svg, /<path/);
  assert.match(svg, /<text/);
});
test("normalizes curves, arcs and shorthand to safe Figma path geometry", () => {
  const path = "M0 0 h20 v30 Q40 50 60 10 A20 20 0 0 1 100 10 z";
  const blob = pathBlob(path);
  assert.ok(blob.length > 50);
  const result = blobPath(blob);
  assert.equal(normalizedPath(result).length, normalizedPath(path).length);
  assert.match(result, /C/);
  assert.throws(() => normalizedPath("M nope"), /无效/);
});
test("design tokens resolve aliases and preserve DTCG structure", () => {
  const tokens = importTokens({
    color: {
      $type: "color",
      brand: { $value: "#5267df" },
      action: { $value: "{color.brand}" },
    },
  });
  assert.equal(tokens[1].value, "#5267df");
  assert.equal(exportTokens(tokens).color.action.$value, "#5267df");
  assert.throws(() => importTokens({ a: { $value: "{b}" }, b: { $value: "{a}" } }), /循环/);
  assert.throws(() => importTokens({ a: { $value: "{missing}" } }), /不存在/);
  assert.throws(() => importTokens(JSON.parse('{"__proto__":{"x":{"$value":1}}}')), /无效/);
});
test("duplicate uses new IDs and connected hierarchy", () => {
  const d = fixture(),
    frame = Object.values(d.nodes).find((n) => n.type === "FRAME"),
    result = duplicateOperations(d, [frame.id]);
  assert.ok(result.operations.length > 3);
  assert.ok(result.operations.every((op) => !d.nodes[op.id]));
  assert.equal(result.operations[0].props.x, frame.x + 24);
  const ids = new Set(result.operations.map((op) => op.id));
  assert.ok(result.operations.slice(1).every((op) => ids.has(op.parentId)));
});
test("rejects malformed or over-sized imports and preserves native document", async () => {
  await assert.rejects(importFile({ name: "large.fig", size: 34e6 }), /32 MB/);
  await assert.rejects(
    importFile({
      name: "bad.sketch",
      size: 2,
      arrayBuffer: async () => new Uint8Array([0, 1]).buffer,
    }),
  );
  const d = fixture(),
    bytes = strToU8(JSON.stringify(d));
  assert.deepEqual(
    await importFile({
      name: "project.design",
      size: bytes.length,
      arrayBuffer: async () => bytes.buffer,
    }),
    d,
  );
  assert.throws(
    () => importSketch(zipSync({ "document.tson": strToU8('{"pages":[]}') }), "empty"),
    /页面/,
  );
});

test("DTCG structured sRGB colors and pixel dimensions apply without replacing raw tokens", () => {
  const token = {
    name: "brand",
    type: "color",
    value: { colorSpace: "srgb", components: [1, 0.5, 0], alpha: 0.5 },
  };
  assert.deepEqual(tokenApplyProps(token), { fill: "#ff800080" });
  assert.deepEqual(tokenApplyProps({ type: "dimension", value: { value: 12, unit: "px" } }), {
    radius: 12,
  });
  assert.equal(
    tokenApplyProps({
      type: "color",
      value: { colorSpace: "display-p3", components: [1, 0, 0] },
    }),
    null,
  );
  assert.equal(token.value.colorSpace, "srgb");
});
test("Figma interchange preserves Flex fill/hug, wrap, distribution and independent padding", async () => {
  const source = fixture(),
    frame = Object.values(source.nodes).find((n) => n.name === "主要按钮");
  Object.assign(frame, {
    layout: "horizontal",
    layoutWrap: true,
    widthSizing: "fixed",
    heightSizing: "hug",
    justify: "space-between",
    align: "center",
    gap: 9,
    counterGap: 13,
    paddingTop: 4,
    paddingRight: 8,
    paddingBottom: 12,
    paddingLeft: 16,
  });
  const label = source.nodes[frame.children[0]];
  Object.assign(label, { widthSizing: "fill", heightSizing: "fixed" });
  const restored = await importFig(await exportFig(source), "Flex");
  const f = Object.values(restored.nodes).find((n) => n.name === "主要按钮");
  for (const key of [
    "layout",
    "layoutWrap",
    "widthSizing",
    "heightSizing",
    "justify",
    "align",
    "gap",
    "counterGap",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
  ])
    assert.equal(f[key], frame[key], key);
  assert.equal(restored.nodes[f.children[0]].widthSizing, "fill");
});
