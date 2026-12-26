import { t as tr } from "./locale.ts";
import { baseNode, emptyDocument, bytesBase64 } from "./document.ts";
import { pathBox, transformPath } from "./geometry.ts";
const num = (el, k, fallback = 0) => {
  const n = parseFloat(el.getAttribute(k));
  return Number.isFinite(n) ? n : fallback;
};
// Parse inert XML and reconstruct allowlisted geometry. Never insert source SVG in the DOM.
export function importSvg(source, name) {
  if (source.length > 8 * 1024 * 1024)
    throw Error(tr("SVG 源文件不能超过 8 MB", "SVG files must be 8 MB or smaller."));
  if (/<!DOCTYPE|<!ENTITY/i.test(source))
    throw Error(
      tr(
        "SVG 不支持文档类型或实体声明",
        "SVG document type and entity declarations are unsupported.",
      ),
    );
  const xml = new DOMParser().parseFromString(source, "image/svg+xml"),
    root = xml.documentElement;
  if (root.localName !== "svg" || xml.querySelector("parsererror"))
    throw Error(tr("SVG 文件无法解析", "The SVG file could not be parsed."));
  const d = emptyDocument(name),
    page = d.nodes[d.pageIds[0]],
    vb = (root.getAttribute("viewBox") || "").trim().split(/[ ,]+/).map(Number),
    width = num(root, "width", vb[2] || 800),
    height = num(root, "height", vb[3] || 600);
  const frame = baseNode("FRAME", page.id, {
    name,
    width,
    height,
    fill: "none",
    clip: true,
  });
  d.nodes[frame.id] = frame;
  page.children.push(frame.id);
  let count = 0,
    skipped = 0;
  const parseColor = (c, otherwise) => {
    if (!c) return otherwise;
    if (c === "none" || c === "transparent") return c;
    if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(c)) return c;
    if (/^#[\da-f]{3}$/i.test(c))
      return (
        "#" +
        c
          .slice(1)
          .split("")
          .map((v) => v + v)
          .join("")
      );
    const m = c.match(/^rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)(?:[, /]+([\d.]+))?\)$/);
    if (m)
      return (
        "#" +
        m
          .slice(1, 4)
          .map((v) => Math.min(255, +v).toString(16).padStart(2, "0"))
          .join("") +
        (m[4]
          ? Math.round(Math.min(1, +m[4]) * 255)
              .toString(16)
              .padStart(2, "0")
          : "")
      );
    return (
      {
        black: "#000000",
        white: "#ffffff",
        red: "#ff0000",
        blue: "#0000ff",
        green: "#008000",
        gray: "#808080",
        yellow: "#ffff00",
        orange: "#ffa500",
        purple: "#800080",
      }[c.toLowerCase()] || otherwise
    );
  };
  const visit = (
    el,
    parent,
    transforms = "",
    inherited: any = { fill: "#000000", stroke: "none", opacity: 1 },
  ) => {
    if (++count > 20000)
      throw Error(tr("SVG 超过 20,000 个元素", "The SVG has more than 20,000 elements."));
    const tag = el.localName;
    if (["defs", "style", "title", "desc", "metadata"].includes(tag)) return;
    if (
      ![
        "svg",
        "g",
        "rect",
        "circle",
        "ellipse",
        "line",
        "polyline",
        "polygon",
        "path",
        "text",
      ].includes(tag)
    ) {
      skipped++;
      return;
    }
    const inline = Object.fromEntries(
      (el.getAttribute("style") || "")
        .split(";")
        .map((s) => s.split(":").map((s) => s.trim()))
        .filter((p) => p.length === 2),
    );
    const attr = (k) => el.getAttribute(k) || inline[k],
      fill = parseColor(attr("fill"), inherited.fill),
      stroke = parseColor(attr("stroke"), inherited.stroke),
      ownOpacity = Number(attr("opacity") || 1),
      opacity = inherited.opacity * (Number.isFinite(ownOpacity) ? ownOpacity : 1),
      transform = [transforms, el.getAttribute("transform") || ""].filter(Boolean).join(" ");
    let path = "",
      n;
    if (tag === "svg" || tag === "g") {
      for (const child of el.children) visit(child, parent, transform, { fill, stroke, opacity });
      return;
    }
    const x = num(el, "x"),
      y = num(el, "y"),
      w = num(el, "width"),
      h = num(el, "height");
    if (tag === "rect") {
      const r = Math.min(num(el, "rx"), w / 2, h / 2);
      path = r
        ? `M ${x + r} ${y} H ${x + w - r} Q ${x + w} ${y} ${x + w} ${y + r} V ${y + h - r} Q ${x + w} ${y + h} ${x + w - r} ${y + h} H ${x + r} Q ${x} ${y + h} ${x} ${y + h - r} V ${y + r} Q ${x} ${y} ${x + r} ${y} Z`
        : `M ${x} ${y} h ${w} v ${h} h ${-w} Z`;
    } else if (tag === "circle" || tag === "ellipse") {
      const cx = num(el, "cx"),
        cy = num(el, "cy"),
        rx = num(el, tag === "circle" ? "r" : "rx"),
        ry = num(el, tag === "circle" ? "r" : "ry");
      path = `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
    } else if (tag === "path") path = attr("d") || "";
    else if (tag === "line")
      path = `M ${num(el, "x1")} ${num(el, "y1")} L ${num(el, "x2")} ${num(el, "y2")}`;
    else if (tag === "polygon" || tag === "polyline") {
      const points = (attr("points") || "").trim().split(/[ ,]+/).map(Number);
      if (points.length % 2 || points.some((v) => !Number.isFinite(v)))
        throw Error(tr("SVG 多边形坐标无效", "Invalid SVG polygon coordinates."));
      path =
        points.reduce((s, v, i) => s + (i % 2 ? " " : i ? " L " : "M ") + v, "") +
        (tag === "polygon" ? " Z" : "");
    }
    if (tag === "text") {
      const fontSize = parseFloat(attr("font-size")) || 16;
      n = baseNode("TEXT", parent, {
        name: attr("id") || tr("文本", "Text"),
        x,
        y: y - fontSize,
        width: Math.max(1, (el.textContent || "").length * fontSize * 0.7),
        height: fontSize * 1.4,
        text: el.textContent || "",
        fontSize,
        fontFamily: attr("font-family") || "Inter",
        fontWeight: Number(attr("font-weight")) || 400,
        fill,
        stroke,
        opacity,
      });
      if (transform) skipped++;
    } else {
      if (!path) return;
      const box = pathBox(transformPath(path, transform));
      n = baseNode("VECTOR", parent, {
        name: attr("id") || tag,
        ...box,
        pathWidth: box.width,
        pathHeight: box.height,
        fill,
        stroke,
        strokeWidth: parseFloat(attr("stroke-width")) || 1,
        opacity,
      });
    }
    if (attr("display") === "none" || attr("visibility") === "hidden") n.visible = false;
    d.nodes[n.id] = n;
    d.nodes[parent].children.push(n.id);
  };
  const rootTransform =
    vb.length === 4
      ? `scale(${width / vb[2]} ${height / vb[3]}) translate(${-vb[0]} ${-vb[1]})`
      : "";
  visit(root, frame.id, rootTransform);
  d.warnings = [
    tr(
      "SVG 已重建为可编辑路径与文字；脚本、外部资源、滤镜、渐变、蒙版和 CSS 样式表不会执行或载入。{0}",
      "The SVG was rebuilt as editable paths and text. Scripts, external resources, filters, gradients, masks, and CSS stylesheets are not executed or loaded.{0}",
      skipped
        ? tr(
            "有 {0} 个效果、元素或文字变换未还原。",
            " Skipped effects, elements, or text transforms: {0}.",
            skipped,
          )
        : "",
    ),
  ];
  return d;
}
export async function importImage(bytes, name, mime) {
  const url = "data:" + mime + ";base64," + bytesBase64(bytes),
    image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () =>
      reject(Error(tr("无法解码图片文件", "The image file could not be decoded.")));
    image.src = url;
  });
  if (image.naturalWidth * image.naturalHeight > 64e6)
    throw Error(tr("图片不能超过 6,400 万像素", "Images must be 64 megapixels or smaller."));
  const d = emptyDocument(name),
    page = d.nodes[d.pageIds[0]],
    n = baseNode("IMAGE", page.id, {
      name,
      width: image.naturalWidth,
      height: image.naturalHeight,
      assetId: "image-1",
      fill: "none",
    });
  page.children.push(n.id);
  d.nodes[n.id] = n;
  d.assets["image-1"] = { mime, data: bytesBase64(bytes) };
  return d;
}
