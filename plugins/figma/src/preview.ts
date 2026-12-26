import { t as tr } from "./locale.ts";
import { bounds } from "./document.ts";
import { exportSvg } from "./formats.ts";
import { textHeight } from "./text-layout.ts";

export function inspectDesign(doc, rootId) {
  const issues: any[] = [],
    visited = new Set();
  const report = (code, node, detail) => {
    if (issues.length < 100) issues.push({ code, nodeId: node.id, name: node.name, detail });
  };
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    const n = doc.nodes[id];
    if (!n || n.visible === false) return;
    if (n.type === "TEXT" && textHeight(n) > n.height + 2)
      report(
        "text_overflow",
        n,
        tr(
          "文字需要约 {0}px 高度，节点仅 {1}px；增加高度、使用 hug 或调整字号。",
          "Text needs about {0}px but the layer is only {1}px tall. Increase the height, use Hug, or adjust the font size.",
          Math.ceil(textHeight(n)),
          n.height,
        ),
      );
    const children = n.children.map((id) => doc.nodes[id]).filter((n) => n && n.visible !== false);
    if (n.type !== "PAGE")
      for (const child of children) {
        if (child.rotation) continue;
        if (
          child.x < -1 ||
          child.y < -1 ||
          child.x + child.width > n.width + 1 ||
          child.y + child.height > n.height + 1
        )
          report(
            n.clip ? "clipped_child" : "outside_parent",
            child,
            tr(
              "超出父图层 {0} 的 {1}×{2} 边界{3}；检查尺寸和自动布局。",
              "Extends beyond parent layer {0} ({1} × {2}){3}. Check sizing and auto layout.",
              n.id,
              n.width,
              n.height,
              n.clip ? tr("，内容会被裁剪", " and will be clipped") : "",
            ),
          );
      }
    const texts = children.filter((c) => c.type === "TEXT");
    for (let i = 0; i < texts.length; i++)
      for (let j = i + 1; j < texts.length; j++) {
        const a = texts[i],
          b = texts[j];
        if (
          !a.rotation &&
          !b.rotation &&
          Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 2 &&
          Math.min(
            a.y + Math.min(a.height, textHeight(a)),
            b.y + Math.min(b.height, textHeight(b)),
          ) -
            Math.max(a.y, b.y) >
            2
        )
          report(
            "text_overlap",
            a,
            tr(
              "与文字图层 {0} 重叠；检查间距和定位。",
              "Overlaps text layer {0}. Check spacing and positioning.",
              b.id,
            ),
          );
      }
    children.forEach((c) => visit(c.id));
  }
  visit(rootId);
  return {
    issues,
    inspectedNodes: visited.size,
    scope: tr(
      "几何检查；视觉质量仍需查看返回图片。旋转图层和有意叠放需人工判断。",
      "These checks cover geometry. Review the rendered image for visual quality, including rotated and intentionally overlapping layers.",
    ),
  };
}

export async function previewDesign(doc, nodeId) {
  const target = nodeId || doc.pageIds[0];
  const node = doc.nodes[target];
  if (!node)
    throw Error(
      tr(
        "预览节点不存在，请读取最新 design_document 后重试",
        "The preview node is missing. Read the latest design_document and try again.",
      ),
    );
  await document.fonts?.ready;
  let scene = doc,
    page = target;
  if (node.type !== "PAGE") {
    page = "__preview_page__";
    while (doc.nodes[page]) page += "_";
    scene = {
      ...doc,
      nodes: {
        ...doc.nodes,
        [target]: { ...node, x: 0, y: 0, rotation: 0 },
        [page]: { id: page, type: "PAGE", children: [target] },
      },
    };
  }
  const box = bounds(scene, page);
  const scale = Math.min(
    1,
    1600 / Math.max(box.width, box.height),
    Math.sqrt(2400000 / (box.width * box.height)),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(box.width * scale));
  canvas.height = Math.max(1, Math.ceil(box.height * scale));
  const image = new Image();
  const svg = exportSvg(scene, page);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () =>
        reject(Error(tr("设计预览渲染失败", "Design preview could not be rendered.")));
      image.src = url;
    });
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/png").split(",")[1];
    if (data.length > 5 * 1024 * 1024)
      throw Error(
        tr(
          "预览过大，请指定单个画框 nodeId",
          "The preview is too large. Specify a single frame nodeId.",
        ),
      );
    return {
      projectId: doc.id,
      revision: doc.revision,
      nodeId: target,
      mime: "image/png",
      data,
      width: canvas.width,
      height: canvas.height,
      scale,
      ...inspectDesign(doc, target),
      next: tr(
        "查看图片并修复布局问题；有多页面/画框时分别预览。修正后再次预览最新 revision，不能只凭保存成功宣称效果通过。",
        "Review the image and fix layout issues. Preview each page or frame separately. After making corrections, preview the latest revision again. A successful save does not verify the design.",
      ),
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
