import { t as tr } from "./locale.ts";
export interface DesignDocument {
  schemaVersion: number;
  id: string;
  name: string;
  revision: number;
  pageIds: string[];
  nodes: Record<string, any>;
  tokens: any[];
  assets: Record<string, any>;
  warnings: string[];
  sceneResources?: any;
}

export const uuidFallback = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return (
    h.slice(0, 8) +
    "-" +
    h.slice(8, 12) +
    "-" +
    h.slice(12, 16) +
    "-" +
    h.slice(16, 20) +
    "-" +
    h.slice(20)
  );
};
export const newId = () =>
  typeof crypto.randomUUID === "function" ? crypto.randomUUID() : uuidFallback();
export const canvasFontFamily = (family) =>
  `${family || "Inter"}, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
const nodeTypes: Record<string, readonly [string, string]> = {
  PAGE: ["页面", "Page"],
  DOCUMENT: ["文档", "Document"],
  FRAME: ["画框", "Frame"],
  RECTANGLE: ["矩形", "Rectangle"],
  ELLIPSE: ["椭圆", "Ellipse"],
  TEXT: ["文本", "Text"],
  LINE: ["直线", "Line"],
  GROUP: ["分组", "Group"],
  COMPONENT: ["组件", "Component"],
  INSTANCE: ["实例", "Instance"],
  VECTOR: ["路径", "Path"],
  IMAGE: ["图片", "Image"],
};
export function nodeTypeLabel(type: string) {
  const names = Object.hasOwn(nodeTypes, type) ? nodeTypes[type] : undefined;
  return names ? tr(names[0], names[1]) : type;
}
export const baseNode = (type, parentId = null, props: any = {}) => ({
  id: newId(),
  type,
  name: nodeTypeLabel(type),
  parentId,
  children: [],
  x: 0,
  y: 0,
  width: 160,
  height: 100,
  rotation: 0,
  fill: ["PAGE", "FRAME", "GROUP", "COMPONENT", "INSTANCE"].includes(type)
    ? "none"
    : type === "TEXT"
      ? "#20243B"
      : "#cbd0db",
  stroke: "none",
  strokeWidth: 1,
  opacity: 1,
  radius: 0,
  visible: true,
  locked: false,
  ...props,
});
export function emptyDocument(name: string = tr("未命名设计", "Untitled design")): DesignDocument {
  const p = baseNode("PAGE", null, { name: tr("页面 1", "Page 1"), fill: "#f4f5f7" });
  return {
    schemaVersion: 1,
    id: newId(),
    name,
    revision: 0,
    pageIds: [p.id],
    nodes: { [p.id]: p },
    tokens: [],
    assets: {},
    warnings: [],
  };
}
export function starterDocument(name = tr("新的设计项目", "New design project")) {
  const d = emptyDocument(name),
    page = d.nodes[d.pageIds[0]];
  const frame = baseNode("FRAME", page.id, {
    name: tr("桌面 · 1440", "Desktop · 1440"),
    x: 80,
    y: 80,
    width: 1440,
    height: 960,
    fill: "#ffffff",
    radius: 16,
    clip: true,
  });
  const add = (type, props, parent = frame) => {
    const n = baseNode(type, parent.id, props);
    d.nodes[n.id] = n;
    parent.children.push(n.id);
    return n;
  };
  d.nodes[frame.id] = frame;
  page.children.push(frame.id);
  add("TEXT", {
    name: tr("品牌", "Brand"),
    x: 72,
    y: 48,
    width: 250,
    height: 36,
    text: "Untitled Studio",
    fontSize: 24,
    fontWeight: 650,
    fontFamily: "Inter",
    fill: "#182231",
  });
  add("TEXT", {
    name: tr("眉题", "Eyebrow"),
    x: 72,
    y: 220,
    width: 500,
    height: 30,
    text: tr("一个想法，无限可能", "One idea, endless possibilities"),
    fontSize: 18,
    fontWeight: 500,
    fill: "#5267df",
  });
  add("TEXT", {
    name: tr("主标题", "Headline"),
    x: 72,
    y: 276,
    width: 1000,
    height: 192,
    text: tr("让下一个好设计\n从这里开始。", "Your next great design\nstarts here."),
    fontSize: 76,
    fontWeight: 700,
    lineHeight: 1.2,
    fill: "#182231",
  });
  add("TEXT", {
    name: tr("说明", "Description"),
    x: 76,
    y: 510,
    width: 760,
    height: 66,
    text: tr(
      "导入灵感，编排图层，与 Agent 一起把想法变成作品。",
      "Import references, arrange layers, and bring ideas to life with your agent.",
    ),
    fontSize: 22,
    fill: "#687385",
  });
  const button = add("FRAME", {
    name: tr("主要按钮", "Primary button"),
    x: 76,
    y: 624,
    width: 224,
    height: 64,
    fill: "#5267df",
    radius: 12,
    layout: "horizontal",
    padding: 16,
    gap: 12,
    align: "center",
  });
  add(
    "TEXT",
    {
      name: tr("按钮文字", "Button text"),
      x: 24,
      y: 18,
      width: 192,
      height: 30,
      text: tr("开始探索  →", "Start exploring  →"),
      fontSize: 22,
      fontWeight: 600,
      fill: "#ffffff",
    },
    button,
  );
  add("RECTANGLE", {
    name: tr("装饰卡片", "Accent card"),
    x: 1040,
    y: 220,
    width: 280,
    height: 420,
    fill: "#f0f2ff",
    radius: 32,
    rotation: 8,
  });
  add("ELLIPSE", {
    name: tr("圆形", "Circle"),
    x: 1090,
    y: 290,
    width: 176,
    height: 176,
    fill: "#bdc6ff",
  });
  d.tokens = [
    { name: "color.brand", type: "color", value: "#5267df" },
    { name: "color.text", type: "color", value: "#182231" },
    { name: "space.base", type: "dimension", value: 8 },
    { name: "radius.card", type: "dimension", value: 12 },
  ];
  return d;
}
export function absolutePosition(doc, id) {
  let x = 0,
    y = 0,
    n = doc.nodes[id];
  const seen = new Set();
  while (n && !seen.has(n.id)) {
    seen.add(n.id);
    if (n.type !== "PAGE") {
      x += n.x || 0;
      y += n.y || 0;
    }
    n = doc.nodes[n.parentId];
  }
  return { x, y };
}
export function bounds(doc, pageId) {
  const nodes = (doc.nodes[pageId]?.children || [])
    .map((id) => doc.nodes[id])
    .filter((n) => n.visible !== false);
  if (!nodes.length) return { x: 0, y: 0, width: 1440, height: 960 };
  const x = Math.min(...nodes.map((n) => n.x)),
    y = Math.min(...nodes.map((n) => n.y));
  return {
    x,
    y,
    width: Math.max(1, ...nodes.map((n) => n.x + n.width - x)),
    height: Math.max(1, ...nodes.map((n) => n.y + n.height - y)),
  };
}
export function duplicateOperations(doc, ids, parentId?: string) {
  const ops: any[] = [],
    mapping = new Map<any, any>();
  const clone = (id, parent, offset) => {
    const n = doc.nodes[id],
      newIdValue = newId();
    mapping.set(id, newIdValue);
    const { id: oldId, type, parentId: oldParent, children, ...props } = n;
    ops.push({
      op: "create",
      id: newIdValue,
      type,
      parentId: parent,
      props: Object.fromEntries(
        Object.entries({ ...props, x: n.x + offset, y: n.y + offset }).filter(
          ([k]) => !["rawScene", "sourceData", "sourceAppearance"].includes(k),
        ),
      ),
    });
    for (const c of children) clone(c, newIdValue, 0);
    return newIdValue;
  };
  const roots = ids.filter((id) => !ids.includes(doc.nodes[id]?.parentId));
  for (const id of roots) clone(id, parentId || doc.nodes[id].parentId, 24);
  if (ops.length > 200)
    throw Error(
      tr(
        "一次最多复制 200 个图层，请缩小选择范围",
        "You can copy up to 200 layers at a time. Reduce the selection.",
      ),
    );
  return { operations: ops, ids: roots.map((id) => mapping.get(id)) };
}
export function importTokens(value) {
  const result: any[] = [],
    lookup = new Map<any, any>();
  const visit = (v, path: string[] = [], inheritedType?: string) => {
    if (path.length > 32)
      throw Error(tr("令牌嵌套不能超过 32 层", "Token nesting is limited to 32 levels."));
    if (path.some((p) => ["__proto__", "constructor", "prototype"].includes(p)))
      throw Error(tr("令牌名称无效", "Invalid token name."));
    if (result.length > 5000)
      throw Error(tr("设计令牌不能超过 5,000 项", "A design can contain up to 5,000 tokens."));
    if (!v || typeof v !== "object") return;
    const type = v.$type || v.type || inheritedType;
    if ("$value" in v || "value" in v) {
      const raw = v.$value ?? v.value;
      lookup.set(path.join("."), raw);
      result.push({
        name: path.join("."),
        type: type || typeof raw,
        value: raw,
      });
      return;
    }
    for (const [k, child] of Object.entries(v))
      if (!k.startsWith("$")) visit(child, [...path, k], type);
  };
  visit(value);
  const resolve = (value, seen = new Set()) => {
    if (typeof value !== "string" || !/^\{[^{}]+\}$/.test(value)) return value;
    const key = value.slice(1, -1);
    if (seen.has(key)) throw Error(tr("令牌引用循环：{0}", "Circular token reference: {0}", key));
    if (!lookup.has(key))
      throw Error(tr("令牌引用不存在：{0}", "Missing token reference: {0}", key));
    return resolve(lookup.get(key), new Set([...seen, key]));
  };
  for (const t of result) t.value = resolve(t.value);
  if (result.length > 5000)
    throw Error(tr("设计令牌不能超过 5,000 项", "A design can contain up to 5,000 tokens."));
  return result;
}
export function exportTokens(tokens) {
  const root: Record<string, any> = {};
  for (const t of tokens) {
    const parts = t.name.split(".");
    let v = root;
    for (const p of parts.slice(0, -1)) {
      if (["__proto__", "constructor", "prototype"].includes(p))
        throw Error(tr("令牌名称无效", "Invalid token name."));
      v[p] ??= {};
      v = v[p];
    }
    const key = parts.at(-1);
    if (["__proto__", "constructor", "prototype"].includes(key))
      throw Error(tr("令牌名称无效", "Invalid token name."));
    v[key] = { $type: t.type, $value: t.value };
  }
  return root;
}
export const bytesBase64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32768)
    s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
};
export const base64Bytes = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

export function tokenApplyProps(token, target = "fill") {
  if (token.type === "typography" && token.value && typeof token.value === "object") {
    const props = Object.fromEntries(
      ["fontFamily", "fontSize", "fontWeight", "lineHeight"]
        .filter((k) => token.value[k] !== undefined)
        .map((k) => [k, token.value[k]]),
    );
    return Object.keys(props).length ? props : null;
  }
  if (token.type === "color") {
    if (typeof token.value === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(token.value))
      return { fill: token.value };
    const v = token.value;
    if (
      v?.colorSpace === "srgb" &&
      Array.isArray(v.components) &&
      v.components.length === 3 &&
      v.components.every((c) => typeof c === "number" && c >= 0 && c <= 1)
    ) {
      const values: any[] = [...v.components, v.alpha ?? 1];
      if (values.some((c) => !Number.isFinite(c) || c < 0 || c > 1)) return null;
      return {
        fill:
          "#" +
          values
            .map((c) =>
              Math.round(c * 255)
                .toString(16)
                .padStart(2, "0"),
            )
            .join(""),
      };
    }
  }
  if (["dimension", "number", "borderRadius", "sizing", "spacing"].includes(token.type)) {
    const v = token.value,
      n =
        typeof v === "number"
          ? v
          : v?.unit === "px"
            ? v.value
            : typeof v === "string" && /^[\d.]+px$/.test(v)
              ? parseFloat(v)
              : NaN;
    if (Number.isFinite(n) && n >= 0) return { [target === "fill" ? "radius" : target]: n };
  }
  return null;
}
