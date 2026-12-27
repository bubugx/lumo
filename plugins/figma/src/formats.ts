import { getLocale, t as tr } from "./locale.ts";
import { textLines } from "./text-layout.ts";
import { layoutSizing } from "@open-pencil/scene-graph/layout";
import { SceneGraph, imageMimeType } from "@open-pencil/scene-graph";
import { materializeFigArchive, writeFigArchive } from "@open-pencil/fig";
import {
  makeDocumentNodeChange,
  makeCanvasNodeChange,
  sceneNodeToKiwi,
} from "@open-pencil/fig/node-change";
import { initCodec, getCompiledSchema, getSchemaBytes } from "@open-pencil/kiwi/fig/codec";
import { deflateSync, unzipSync, zipSync, strToU8, strFromU8 } from "fflate";
import {
  baseNode,
  canvasFontFamily,
  emptyDocument,
  bounds,
  bytesBase64,
  base64Bytes,
} from "./document.ts";

import { blobPath, pathBlob, transformPath, normalizedPath } from "./geometry.ts";
import { importSvg, importImage } from "./import-svg.ts";
import { worldMatrix, transformPoint } from "./interaction.ts";
const color = (c) =>
  c
    ? "#" +
      [c.r ?? c.red, c.g ?? c.green, c.b ?? c.blue, c.a ?? c.alpha ?? 1]
        .map((v) =>
          Math.round(Math.max(0, Math.min(1, v)) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    : "none";
export const rgba = (hex) => {
  if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex || "")) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: parseInt(hex.slice(1, 3), 16) / 255,
    g: parseInt(hex.slice(3, 5), 16) / 255,
    b: parseInt(hex.slice(5, 7), 16) / 255,
    a: hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1,
  };
};
const safePlain = (value) =>
  JSON.parse(
    JSON.stringify(value, (_, v) => (v instanceof Uint8Array ? { $bytes: bytesBase64(v) } : v)),
  );
const revive = (value) =>
  JSON.parse(JSON.stringify(value), (_, v) =>
    v && typeof v === "object" && typeof v.$bytes === "string" ? base64Bytes(v.$bytes) : v,
  );
export function fromScene(graph, name) {
  const d = emptyDocument(name);
  d.pageIds = [];
  d.nodes = {};
  const supported = new Set([
    "PAGE",
    "FRAME",
    "GROUP",
    "RECTANGLE",
    "ELLIPSE",
    "TEXT",
    "LINE",
    "VECTOR",
    "COMPONENT",
    "INSTANCE",
  ]);
  for (const p of graph.getPages()) d.pageIds.push(p.id);
  const visit = (n) => {
    const paint = n.fills?.find((f) => f.visible !== false),
      stroke = n.strokes?.[0];
    const kind =
      n.type === "CANVAS"
        ? "PAGE"
        : supported.has(n.type)
          ? n.type
          : n.fillGeometry?.length
            ? "VECTOR"
            : "GROUP";
    const v = baseNode(kind, kind === "PAGE" ? null : n.parentId, {
      id: n.id,
      name: n.name,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      rotation: n.rotation,
      opacity: n.opacity,
      radius: n.cornerRadius || 0,
      fill: color(paint?.color),
      stroke: color(stroke?.color),
      strokeWidth: stroke?.weight || 0,
      text: n.text,
      fontSize: n.fontSize,
      fontFamily: n.fontFamily,
      fontWeight: n.fontWeight,
      lineHeight: n.lineHeight ? n.lineHeight / (n.fontSize || 16) : 1.2,
      textAlign: (n.textAlignHorizontal || "LEFT").toLowerCase(),
      visible: n.visible,
      locked: n.locked,
      clip: n.clipsContent,
      layout:
        n.layoutMode === "HORIZONTAL"
          ? "horizontal"
          : n.layoutMode === "VERTICAL"
            ? "vertical"
            : "none",
      gap: n.itemSpacing || 0,
      padding: n.paddingTop || 0,
      paddingTop: n.paddingTop || 0,
      paddingRight: n.paddingRight || 0,
      paddingBottom: n.paddingBottom || 0,
      paddingLeft: n.paddingLeft || 0,
      layoutWrap: n.layoutWrap === "WRAP",
      justify:
        {
          MIN: "start",
          CENTER: "center",
          MAX: "end",
          SPACE_BETWEEN: "space-between",
        }[n.primaryAxisAlign] || "start",
      align:
        { MIN: "start", CENTER: "center", MAX: "end", STRETCH: "stretch" }[n.counterAxisAlign] ||
        "start",
      counterGap: n.counterAxisSpacing || 0,
      widthSizing: layoutSizing(graph, n, "HORIZONTAL").toLowerCase(),
      heightSizing: layoutSizing(graph, n, "VERTICAL").toLowerCase(),
      layoutPositioning: n.layoutPositioning === "ABSOLUTE" ? "absolute" : "auto",
      ...(n.minWidth != null ? { minWidth: n.minWidth } : {}),
      ...(n.maxWidth != null ? { maxWidth: n.maxWidth } : {}),
      ...(n.minHeight != null ? { minHeight: n.minHeight } : {}),
      ...(n.maxHeight != null ? { maxHeight: n.maxHeight } : {}),
      children: [...n.childIds],
      rawScene: safePlain(n),
    });
    v.path = (n.fillGeometry || n.strokeGeometry || [])
      .map((g) => blobPath(g.commandsBlob))
      .join(" ");
    v.pathWidth = n.width;
    v.pathHeight = n.height;
    v.sourceAppearance = { fill: v.fill, stroke: v.stroke, path: v.path };
    if (paint?.type === "IMAGE" && paint.imageHash) {
      v.assetId = paint.imageHash;
      v.type = n.childIds.length ? kind : "IMAGE";
    }
    d.nodes[v.id] = v;
    for (const id of n.childIds) {
      const child = graph.getNode(id);
      if (child) visit(child);
    }
  };
  for (const p of graph.getPages()) visit(p);
  d.assets = Object.fromEntries(
    [...graph.images].map(([key, bytes]) => [
      key,
      { mime: imageMimeType(bytes) || "image/png", data: bytesBase64(bytes) },
    ]),
  );
  d.warnings = [
    tr(
      "导入保留原始图层数据；当前画布的复杂矢量、蒙版、渐变、组件变体和字体排版可能与源软件不同。请在目标软件复核导出效果。",
      "Original layer data is preserved. Complex vectors, masks, gradients, component variants, and typography may render differently here. Check the export in the destination app.",
    ),
  ];
  d.sceneResources = safePlain({
    variables: [...graph.variables],
    variableCollections: [...graph.variableCollections],
  });
  return d;
}
export function toScene(doc) {
  const graph = new SceneGraph();
  for (const page of graph.getPages()) graph.deleteNode(page.id);
  const add = (id, parent) => {
    const n = doc.nodes[id],
      raw = n.rawScene ? revive(n.rawScene) : {};
    const overrides: Record<string, any> = {
      ...raw,
      name: n.name,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      rotation: n.rotation || 0,
      opacity: n.opacity ?? 1,
      cornerRadius: n.radius || 0,
      visible: n.visible !== false,
      locked: !!n.locked,
      clipsContent: !!n.clip,
      text: n.text || "",
      fontSize: n.fontSize || 16,
      fontFamily: n.fontFamily || "Inter",
      fontWeight: n.fontWeight || 400,
      layoutMode:
        n.layout === "horizontal" ? "HORIZONTAL" : n.layout === "vertical" ? "VERTICAL" : "NONE",
      itemSpacing: n.gap || 0,
      paddingTop: n.paddingTop ?? n.padding ?? 0,
      paddingRight: n.paddingRight ?? n.padding ?? 0,
      paddingBottom: n.paddingBottom ?? n.padding ?? 0,
      paddingLeft: n.paddingLeft ?? n.padding ?? 0,
      layoutWrap: n.layoutWrap ? "WRAP" : "NO_WRAP",
      primaryAxisAlign:
        {
          start: "MIN",
          center: "CENTER",
          end: "MAX",
          "space-between": "SPACE_BETWEEN",
        }[n.justify] || "MIN",
      counterAxisAlign:
        { start: "MIN", center: "CENTER", end: "MAX", stretch: "STRETCH" }[n.align] || "MIN",
      counterAxisSpacing: n.counterGap ?? n.gap ?? 0,
      primaryAxisSizing:
        (n.layout === "vertical" ? n.heightSizing : n.widthSizing) === "hug" ? "HUG" : "FIXED",
      counterAxisSizing:
        (n.layout === "vertical" ? n.widthSizing : n.heightSizing) === "hug" ? "HUG" : "FIXED",
      layoutGrow:
        (doc.nodes[n.parentId]?.layout === "vertical" ? n.heightSizing : n.widthSizing) === "fill"
          ? 1
          : 0,
      layoutAlignSelf:
        (doc.nodes[n.parentId]?.layout === "vertical" ? n.widthSizing : n.heightSizing) === "fill"
          ? "STRETCH"
          : "AUTO",
      layoutPositioning: n.layoutPositioning === "absolute" ? "ABSOLUTE" : "AUTO",
      minWidth: n.minWidth ?? null,
      maxWidth: n.maxWidth ?? null,
      minHeight: n.minHeight ?? null,
      maxHeight: n.maxHeight ?? null,
      fills:
        n.fill && n.fill !== "none"
          ? [{ type: "SOLID", color: rgba(n.fill), opacity: 1, visible: true }]
          : [],
      strokes:
        n.stroke && n.stroke !== "none"
          ? [
              {
                type: "SOLID",
                color: rgba(n.stroke),
                weight: n.strokeWidth || 1,
                opacity: 1,
                visible: true,
                align: "CENTER",
              },
            ]
          : [],
    };
    if (n.assetId)
      overrides.fills = [
        {
          type: "IMAGE",
          imageHash: n.assetId,
          color: { r: 1, g: 1, b: 1, a: 1 },
          opacity: 1,
          visible: true,
          imageScaleMode: "FILL",
        },
      ];
    if (n.rawScene && n.sourceAppearance?.fill === n.fill)
      overrides.fills = raw.fills || overrides.fills;
    if (n.rawScene && n.sourceAppearance?.stroke === n.stroke)
      overrides.strokes = (raw.strokes || []).map((s) => ({
        ...s,
        weight: n.strokeWidth ?? s.weight,
      }));
    overrides.lineHeight = (n.lineHeight || 1.2) * (n.fontSize || 16);
    overrides.textAlignHorizontal = (n.textAlign || "left").toUpperCase();
    if (n.type === "VECTOR" && n.path) {
      const blob = pathBlob(
        n.path,
        n.width / (n.pathWidth || n.width || 1),
        n.height / (n.pathHeight || n.height || 1),
      );
      overrides.fillGeometry = [{ windingRule: "NONZERO", commandsBlob: blob }];
      overrides.strokeGeometry = [];
      overrides.vectorNetwork = null;
    }
    delete overrides.id;
    delete overrides.parentId;
    delete overrides.childIds;
    const node = graph.createNodeWithId(
      id,
      n.type === "PAGE" ? "CANVAS" : n.type === "IMAGE" ? "RECTANGLE" : n.type,
      parent,
      overrides,
    );
    for (const child of n.children) add(child, node.id);
    return node;
  };
  for (const id of doc.pageIds) add(id, graph.rootId);
  for (const [key, asset] of Object.entries<any>(doc.assets || {}))
    graph.images.set(key, base64Bytes(asset.data));
  const resources = revive(doc.sceneResources || {});
  graph.variables = new Map<any, any>(resources.variables || []);
  graph.variableCollections = new Map<any, any>(resources.variableCollections || []);
  return graph;
}
export async function importFig(bytes, name) {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const { graph } = materializeFigArchive(buffer);
  return fromScene(graph, name);
}
export async function exportFig(doc) {
  await initCodec();
  const graph = toScene(doc),
    counter = { value: 1 },
    blobs: any[] = [],
    changes: any[] = [],
    mapping = new Map<any, any>();
  const docGuid = { sessionID: 0, localID: 0 };
  changes.push(makeDocumentNodeChange(docGuid));
  for (const n of graph.getAllNodes())
    if (n.id !== graph.rootId) mapping.set(n.id, { sessionID: 1, localID: counter.value++ });
  const pages = graph.getPages();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i],
      guid = mapping.get(page.id);
    changes.push(makeCanvasNodeChange(guid, docGuid, String.fromCharCode(97 + i), page.name));
    for (const [index, child] of graph.getChildren(page.id).entries())
      changes.push(
        ...sceneNodeToKiwi(child, guid, index, counter, graph, blobs, {
          nodeIdToGuid: mapping,
        }),
      );
  }
  const message: Record<string, any> = {
    type: "NODE_CHANGES",
    sessionID: 0,
    ackID: 0,
    nodeChanges: changes,
    blobs: blobs.map((bytes) => ({ bytes })),
  };
  const kiwiData = getCompiledSchema().encodeMessage(message);
  return writeFigArchive({
    schemaDeflated: deflateSync(getSchemaBytes()),
    kiwiData,
    thumbnailPNG: base64Bytes(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
    ),
    metaJSON: JSON.stringify({ file_name: doc.name, version: 1 }),
    images: [...graph.images].map(([name, data]) => ({ name, data })),
  });
}
function boundedUnzip(bytes) {
  let total = 0;
  return unzipSync(bytes, {
    filter(entry) {
      total += entry.originalSize;
      if (total > 128 * 1024 * 1024 || entry.originalSize > 64 * 1024 * 1024)
        throw Error(tr("解压后的设计文件过大", "The uncompressed design file is too large."));
      return true;
    },
  });
}
export function importSketch(bytes, name) {
  const files = boundedUnzip(bytes),
    read = (path) => (files[path] ? JSON.parse(strFromU8(files[path])) : null);
  const source = read("document.tson");
  if (!source)
    throw Error(
      tr(
        "不是有效的 Sketch 文件：缺少 document.tson",
        "Invalid Sketch file: document.tson is missing.",
      ),
    );
  const d = emptyDocument(name);
  d.pageIds = [];
  d.nodes = {};
  const visit = (s, parent = null) => {
    const kind =
      {
        _class: "",
        page: "PAGE",
        artboard: "FRAME",
        group: "GROUP",
        rectangle: "RECTANGLE",
        oval: "ELLIPSE",
        text: "TEXT",
        shapePath: "VECTOR",
        shapeGroup: "GROUP",
        symbolMaster: "COMPONENT",
        symbolInstance: "INSTANCE",
        bitmap: "IMAGE",
      }[s._class] || "GROUP";
    const f = s.frame || {},
      paint = s.style?.fills?.find((f) => f.isEnabled),
      border = s.style?.borders?.find((f) => f.isEnabled),
      attrs = s.attributedString?.attributes?.[0]?.attributes || {},
      font = attrs.MSAttributedStringFontAttribute?.attributes || {};
    const n = baseNode(kind, parent, {
      id: s.do_objectID || crypto.randomUUID(),
      name: s.name || kind,
      x: f.x || 0,
      y: f.y || 0,
      width: f.width || 1,
      height: f.height || 1,
      rotation: s.rotation || 0,
      fill: color(paint?.color),
      stroke: color(border?.color),
      strokeWidth: border?.thickness || 0,
      opacity: s.style?.contextSettings?.opacity ?? 1,
      visible: s.isVisible !== false,
      locked: !!s.isLocked,
      text: s.attributedString?.string || "",
      fontSize: font.size || 16,
      fontFamily: font.name || "Inter",
      fontWeight: 400,
      radius: s.fixedRadius || s.points?.[0]?.cornerRadius || 0,
    });
    if (kind === "VECTOR" && s.points?.length) {
      const point = (v) =>
        String(v || "{0, 0}")
          .replace(/[{}]/g, "")
          .split(",")
          .map(Number);
      const xy = (p) => {
        const [x, y] = point(p);
        return [x * n.width, y * n.height];
      };
      let path = "";
      for (let i = 0; i < s.points.length; i++) {
        const current = s.points[i],
          p = xy(current.point);
        if (!i) path += "M " + p.join(" ");
        else {
          const prev = s.points[i - 1];
          path +=
            prev.hasCurveFrom || current.hasCurveTo
              ? " C " +
                xy(prev.curveFrom || prev.point).join(" ") +
                " " +
                xy(current.curveTo || current.point).join(" ") +
                " " +
                p.join(" ")
              : " L " + p.join(" ");
        }
      }
      if (s.isClosed) path += " Z";
      n.path = path;
      n.pathWidth = n.width;
      n.pathHeight = n.height;
    }
    if (kind === "TEXT")
      n.fill = color(attrs.MSAttributedStringColorAttribute || { r: 0, g: 0, b: 0 });
    if (kind === "IMAGE" && s.image?._ref) {
      const asset = files[s.image._ref];
      if (asset) {
        n.assetId = n.id;
        d.assets[n.id] = { mime: "image/png", data: bytesBase64(asset) };
      }
    }
    d.nodes[n.id] = n;
    for (const child of s.layers || []) {
      const c = visit(child, n.id);
      n.children.push(c.id);
    }
    return n;
  };
  for (const page of source.pages || []) {
    const p = page._ref ? read(page._ref + ".json") : page;
    if (p) {
      const n = visit(p);
      d.pageIds.push(n.id);
    }
  }
  if (!d.pageIds.length)
    throw Error(tr("Sketch 文件没有可导入页面", "The Sketch file has no pages to import."));
  d.warnings = [
    tr(
      "Sketch 基础图层、文本、图片和颜色已导入；复杂路径、蒙版、符号覆盖与原型交互需要复核。",
      "Basic Sketch layers, text, images, and colors were imported. Review complex paths, masks, symbol overrides, and prototype interactions.",
    ),
  ];
  return d;
}
export function exportSketch(doc) {
  const rgbaSketch = (c) => {
    const { r, g, b, a } = rgba(c);
    return { _class: "color", red: r, green: g, blue: b, alpha: a };
  };
  const layer = (id) => {
    const n = doc.nodes[id];
    const cls =
      {
        PAGE: "page",
        FRAME: "artboard",
        GROUP: "group",
        RECTANGLE: "rectangle",
        ELLIPSE: "oval",
        TEXT: "text",
        COMPONENT: "symbolMaster",
        INSTANCE: "group",
        IMAGE: "bitmap",
        VECTOR: "shapePath",
        LINE: "shapePath",
      }[n.type] || "group";
    const result: Record<string, any> = {
      _class: cls,
      do_objectID: n.id,
      name: n.name,
      frame: {
        _class: "rect",
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
      },
      rotation: n.rotation || 0,
      isVisible: n.visible !== false,
      isLocked: !!n.locked,
      style: {
        _class: "style",
        fills:
          n.fill && n.fill !== "none"
            ? [
                {
                  _class: "fill",
                  isEnabled: true,
                  fillType: 0,
                  color: rgbaSketch(n.fill),
                },
              ]
            : [],
        borders: [],
        contextSettings: {
          _class: "graphicsContextSettings",
          opacity: n.opacity ?? 1,
          blendMode: 0,
        },
      },
      layers: n.children.map(layer),
    };
    if (n.type === "TEXT")
      result.attributedString = {
        _class: "attributedString",
        string: n.text || "",
        attributes: [
          {
            _class: "stringAttribute",
            location: 0,
            length: (n.text || "").length,
            attributes: {
              MSAttributedStringFontAttribute: {
                _class: "fontDescriptor",
                attributes: {
                  name: n.fontFamily || "Inter",
                  size: n.fontSize || 16,
                },
              },
              MSAttributedStringColorAttribute: rgbaSketch(n.fill),
            },
          },
        ],
      };
    if (n.stroke && n.stroke !== "none")
      result.style.borders = [
        {
          _class: "border",
          isEnabled: true,
          fillType: 0,
          color: rgbaSketch(n.stroke),
          thickness: n.strokeWidth || 1,
          position: 0,
        },
      ];
    if (n.type === "RECTANGLE") {
      result.fixedRadius = n.radius || 0;
      result.points = [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ].map(([x, y]) => ({
        _class: "curvePoint",
        point: `{${x}, ${y}}`,
        curveFrom: `{${x}, ${y}}`,
        curveTo: `{${x}, ${y}}`,
        cornerRadius: n.radius || 0,
        curveMode: 1,
        hasCurveFrom: false,
        hasCurveTo: false,
      }));
      result.isClosed = true;
    }
    if (n.type === "COMPONENT") result.symbolID = n.id;
    if (n.assetId)
      result.image = {
        _class: "MSJSONFileReference",
        _ref_class: "MSImageData",
        _ref: "images/" + n.assetId,
      };
    if (n.type === "LINE" || (n.type === "VECTOR" && n.path)) {
      const commands = normalizedPath(
          n.type === "LINE"
            ? `M 0 0 L ${n.width} ${n.height}`
            : transformPath(
                n.path,
                `scale(${n.width / (n.pathWidth || n.width || 1)} ${n.height / (n.pathHeight || n.height || 1)})`,
              ),
        ),
        points: any[] = [];
      for (const c of commands) {
        if (c[0] === "Z") {
          result.isClosed = true;
          continue;
        }
        const xy = (x, y) => `{${x / (n.width || 1)}, ${y / (n.height || 1)}}`,
          p = xy(c.at(-2), c.at(-1));
        if (c[0] === "C" && points.length) {
          const prev = points.at(-1);
          prev.hasCurveFrom = true;
          prev.curveFrom = xy(c[1], c[2]);
        }
        points.push({
          _class: "curvePoint",
          point: p,
          curveFrom: p,
          curveTo: c[0] === "C" ? xy(c[3], c[4]) : p,
          cornerRadius: 0,
          curveMode: c[0] === "C" ? 2 : 1,
          hasCurveFrom: false,
          hasCurveTo: c[0] === "C",
        });
      }
      result.points = points;
      result.isClosed ??= false;
    }
    return result;
  };
  const files: Record<string, any> = {
    "meta.json": strToU8(
      JSON.stringify({
        version: 136,
        compatibilityVersion: 99,
        app: "com.bohemiancoding.sketch3",
        appVersion: "2025.1",
        variant: "NONAPPSTORE",
        pagesAndArtboards: {},
      }),
    ),
    "document.tson": strToU8(
      JSON.stringify({
        _class: "document",
        do_objectID: doc.id,
        pages: doc.pageIds.map((id) => ({
          _class: "MSJSONFileReference",
          _ref_class: "MSImmutablePage",
          _ref: "pages/" + id,
        })),
        assets: { _class: "assetCollection", colors: [] },
        layerStyles: { _class: "sharedStyleContainer", objects: [] },
        layerTextStyles: { _class: "sharedTextStyleContainer", objects: [] },
        symbols: [],
      }),
    ),
    "user.json": strToU8("{}"),
  };
  for (const [id, a] of Object.entries<any>(doc.assets || {}))
    files["images/" + id] = base64Bytes(a.data);
  for (const id of doc.pageIds) files["pages/" + id + ".json"] = strToU8(JSON.stringify(layer(id)));
  return zipSync(files);
}
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
export function exportSvg(doc, pageId = doc.pageIds[0], options: any = {}) {
  const ids = options.ids?.filter((id) => {
    let node = doc.nodes[id];
    if (!node || node.visible === false) return false;
    while ((node = doc.nodes[node.parentId])) if (options.ids.includes(node.id)) return false;
    return true;
  });
  const points = ids?.flatMap((id) => {
    const n = doc.nodes[id],
      m = worldMatrix(doc, id);
    return [
      { x: 0, y: 0 },
      { x: n.width, y: 0 },
      { x: 0, y: n.height },
      { x: n.width, y: n.height },
    ].map((p) => transformPoint(m, p));
  });
  const b = points?.length
    ? {
        x: Math.min(...points.map((p) => p.x)),
        y: Math.min(...points.map((p) => p.y)),
        width: Math.max(
          1,
          Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x)),
        ),
        height: Math.max(
          1,
          Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y)),
        ),
      }
    : bounds(doc, pageId);
  const draw = (id) => {
    const n = doc.nodes[id];
    if (n.visible === false) return "";
    const attrs = `fill="${esc(n.fill || "none")}" stroke="${esc(n.stroke || "none")}" stroke-width="${n.strokeWidth || 0}"`;
    let body = "";
    if (n.type === "TEXT")
      body = `<text ${attrs} font-family="${esc(canvasFontFamily(n.fontFamily))}" font-size="${n.fontSize || 16}" font-weight="${n.fontWeight || 400}">${textLines(
        n,
      )
        .map(
          (l, i) =>
            `<tspan x="${n.textAlign === "center" ? n.width / 2 : n.textAlign === "right" ? n.width : 0}" text-anchor="${n.textAlign === "center" ? "middle" : n.textAlign === "right" ? "end" : "start"}" y="${(n.fontSize || 16) * (1 + i * (n.lineHeight || 1.2))}">${esc(l)}</tspan>`,
        )
        .join("")}</text>`;
    else if (n.type === "ELLIPSE")
      body = `<ellipse cx="${n.width / 2}" cy="${n.height / 2}" rx="${n.width / 2}" ry="${n.height / 2}" ${attrs}/>`;
    else if (n.type === "VECTOR" && n.path)
      body = `<path transform="scale(${n.width / (n.pathWidth || n.width || 1)} ${n.height / (n.pathHeight || n.height || 1)})" d="${esc(n.path)}" ${attrs}/>`;
    else if (n.type === "LINE") body = `<line x2="${n.width}" y2="${n.height}" ${attrs}/>`;
    else if (n.type === "IMAGE" && doc.assets?.[n.assetId]) {
      const a = doc.assets[n.assetId];
      if (/^image\/(png|jpeg|webp|gif)$/.test(a.mime) && /^[A-Za-z0-9+/=]+$/.test(a.data))
        body = `<image width="${n.width}" height="${n.height}" href="data:${a.mime};base64,${a.data}"/>`;
    } else body = `<rect width="${n.width}" height="${n.height}" rx="${n.radius || 0}" ${attrs}/>`;
    const clipId = "clip-" + bytesBase64(strToU8(id)).replace(/[^a-z0-9]/gi, "");
    const children = n.children.map(draw).join("");
    const content = n.clip
      ? `<defs><clipPath id="${clipId}"><rect width="${n.width}" height="${n.height}" rx="${n.radius || 0}"/></clipPath></defs><g clip-path="url(#${clipId})">${children}</g>`
      : children;
    return `<g transform="translate(${n.x} ${n.y}) rotate(${n.rotation || 0} ${n.width / 2} ${n.height / 2})" opacity="${n.opacity ?? 1}">${body}${content}</g>`;
  };
  const content = ids
    ? ids
        .map(
          (id) =>
            `<g transform="matrix(${worldMatrix(doc, doc.nodes[id].parentId).join(" ")})">${draw(id)}</g>`,
        )
        .join("")
    : doc.nodes[pageId].children.map(draw).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${options.width || b.width}" height="${options.height || b.height}" viewBox="${b.x} ${b.y} ${b.width} ${b.height}">${content}</svg>`;
}
export function imageExportSize(width, height) {
  if (![width, height].every((n) => Number.isFinite(n) && n > 0))
    throw Error(tr("导出区域尺寸无效", "The export area has invalid dimensions."));
  const scale = Math.min(1, 8192 / width, 8192 / height, Math.sqrt(16e6 / width / height));
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
    scale,
  };
}
export async function importFile(file) {
  if (file.size > 32 * 1024 * 1024)
    throw Error(tr("单个导入文件不能超过 32 MB", "Each import file must be 32 MB or smaller."));
  if (
    typeof window !== "undefined" &&
    typeof Worker !== "undefined" &&
    typeof __DESIGN_IMPORT_WORKER__ !== "undefined" &&
    /\.(fig|sketch)$/i.test(file.name)
  ) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(
          new Blob([__DESIGN_IMPORT_WORKER__], { type: "text/javascript" }),
        ),
        worker = new Worker(url);
      const finish = () => {
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
      };
      const timer = setTimeout(() => {
        finish();
        reject(
          Error(
            tr(
              "设计文件解析超过 45 秒，已停止。请减少文件页面或图层后重试。",
              "Import timed out after 45 seconds. Reduce the number of pages or layers and try again.",
            ),
          ),
        );
      }, 45000);
      worker.onmessage = ({ data }) => {
        finish();
        if (data.error) reject(Error(data.error));
        else resolve(data.document);
      };
      worker.onerror = () => {
        finish();
        reject(
          Error(
            tr(
              "设计文件解析失败，请检查文件是否完整",
              "Could not read the design file. Check that it is complete.",
            ),
          ),
        );
      };
      worker.postMessage({ file, locale: getLocale() });
    });
  }
  const bytes = new Uint8Array(await file.arrayBuffer()),
    ext = file.name.split(".").at(-1).toLowerCase(),
    name = file.name.replace(/\.[^.]+$/, "");
  if (ext === "fig") {
    if (bytes[0] === 80) boundedUnzip(bytes);
    return importFig(bytes, name);
  }
  if (ext === "svg") return importSvg(strFromU8(bytes), name);
  if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext))
    return importImage(
      bytes,
      name,
      ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/" + ext,
    );
  if (ext === "sketch") return importSketch(bytes, name);
  if (ext === "json" || ext === "design") {
    const d = JSON.parse(strFromU8(bytes));
    if (!d.nodes || !d.pageIds)
      throw Error(
        tr(
          "请选择 Lumo Design 文档；设计令牌请通过设计系统导入",
          "Choose a Lumo Design document. Use Design System to import design tokens.",
        ),
      );
    return d;
  }
  throw Error(
    tr(
      "支持 .fig、.sketch、.design 和设计文档 JSON；其他软件可先导出这些格式或 SVG。",
      "Import a .fig, .sketch, .design, or design document JSON file. From other apps, export to one of these formats or SVG first.",
    ),
  );
}
