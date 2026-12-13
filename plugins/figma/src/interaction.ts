import { normalizedPath, pathString } from "./geometry.ts";

export const transformPoint = (m, p) => ({
  x: m[0] * p.x + m[2] * p.y + m[4],
  y: m[1] * p.x + m[3] * p.y + m[5],
});
const multiply = (a, b) => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];
export function worldMatrix(doc, id) {
  const chain: any[] = [];
  let n = doc.nodes[id];
  while (n && n.type !== "PAGE") {
    chain.unshift(n);
    n = doc.nodes[n.parentId];
  }
  return chain.reduce(
    (m, n) => {
      const r = ((n.rotation || 0) * Math.PI) / 180,
        c = Math.cos(r),
        s = Math.sin(r),
        x = n.width / 2,
        y = n.height / 2;
      return multiply(m, [c, s, -s, c, n.x + x - c * x + s * y, n.y + y - s * x - c * y]);
    },
    [1, 0, 0, 1, 0, 0],
  );
}
export function localPoint(doc, id, p) {
  const m = worldMatrix(doc, id),
    det = m[0] * m[3] - m[1] * m[2],
    x = p.x - m[4],
    y = p.y - m[5];
  return { x: (m[3] * x - m[2] * y) / det, y: (-m[1] * x + m[0] * y) / det };
}
export function marqueeNodes(doc, page, start, end, scope?: string) {
  const rect: Record<string, any> = {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      right: Math.max(start.x, end.x),
      bottom: Math.max(start.y, end.y),
    },
    found: any[] = [];
  const visit = (id) => {
    const n = doc.nodes[id];
    if (!n || n.visible === false || n.locked) return;
    const m = worldMatrix(doc, id),
      points = [
        { x: 0, y: 0 },
        { x: n.width, y: 0 },
        { x: 0, y: n.height },
        { x: n.width, y: n.height },
      ].map((p) => transformPoint(m, p));
    const b: Record<string, any> = {
      x: Math.min(...points.map((p) => p.x)),
      y: Math.min(...points.map((p) => p.y)),
      right: Math.max(...points.map((p) => p.x)),
      bottom: Math.max(...points.map((p) => p.y)),
    };
    const inside =
      b.x >= rect.x && b.y >= rect.y && b.right <= rect.right && b.bottom <= rect.bottom;
    if (
      inside ||
      (!n.children.length &&
        b.x <= rect.right &&
        b.right >= rect.x &&
        b.y <= rect.bottom &&
        b.bottom >= rect.y)
    )
      found.push(id);
    else n.children.forEach(visit);
  };
  (doc.nodes[scope || page]?.children || []).forEach(visit);
  return found;
}
export function penPath(points, closed = false) {
  if (!points.length) return "";
  const segments: any[] = [["M", points[0].x, points[0].y]];
  const connect = (a, b) =>
    a.hx || a.hy || b.hx || b.hy
      ? ["C", a.x + (a.hx || 0), a.y + (a.hy || 0), b.x - (b.hx || 0), b.y - (b.hy || 0), b.x, b.y]
      : ["L", b.x, b.y];
  for (let i = 1; i < points.length; i++) segments.push(connect(points[i - 1], points[i]));
  if (closed) {
    segments.push(connect(points.at(-1), points[0]), ["Z"]);
  }
  return pathString(segments);
}
export function pathHandles(path) {
  const segments = normalizedPath(path),
    handles: any[] = [];
  let prior = null;
  segments.forEach((s, index) => {
    if (s[0] === "Z") return;
    const anchor: Record<string, any> = {
      index,
      offset: s.length - 2,
      x: s.at(-2),
      y: s.at(-1),
      kind: "anchor",
    };
    if (s[0] === "C")
      handles.push(
        { index, offset: 1, x: s[1], y: s[2], kind: "control", anchor: prior },
        { index, offset: 3, x: s[3], y: s[4], kind: "control", anchor },
      );
    handles.push(anchor);
    prior = anchor;
  });
  return { segments, handles };
}
export function movePathHandle(path, index, offset, point) {
  const { segments } = pathHandles(path),
    s = segments[index],
    dx = point.x - s[offset],
    dy = point.y - s[offset + 1];
  s[offset] = point.x;
  s[offset + 1] = point.y;
  if (offset === s.length - 2) {
    if (s[0] === "C") {
      s[3] += dx;
      s[4] += dy;
    }
    const next = segments[index + 1];
    if (next?.[0] === "C") {
      next[1] += dx;
      next[2] += dy;
    }
  }
  return pathString(segments);
}
