import { t as tr } from "./locale.ts";
import svgpath from "svgpath";
// Normalize every SVG command, including arcs and shorthand, before encoding .fig geometry.
export function normalizedPath(path) {
  const parsed = svgpath(path || "")
    .abs()
    .unarc()
    .unshort() as ReturnType<typeof svgpath> & { err: string; segments: any[][] };
  if (parsed.err) throw Error(tr("SVG 路径无效：", "Invalid SVG path:") + parsed.err);
  let x = 0,
    y = 0,
    sx = 0,
    sy = 0;
  const result: any[] = [];
  for (const segment of parsed.segments) {
    const [c, ...p] = segment;
    let out = segment;
    if (c === "H") out = ["L", p[0], y];
    else if (c === "V") out = ["L", x, p[0]];
    else if (c === "Q")
      out = [
        "C",
        x + (2 / 3) * (p[0] - x),
        y + (2 / 3) * (p[1] - y),
        p[2] + (2 / 3) * (p[0] - p[2]),
        p[3] + (2 / 3) * (p[1] - p[3]),
        p[2],
        p[3],
      ];
    if (out[0] === "Z") {
      x = sx;
      y = sy;
    } else {
      x = out.at(-2);
      y = out.at(-1);
      if (out[0] === "M") {
        sx = x;
        sy = y;
      }
    }
    if (
      !["M", "L", "C", "Z"].includes(out[0]) ||
      out.slice(1).some((v) => !Number.isFinite(v) || Math.abs(v) > 1e7)
    )
      throw Error(tr("SVG 路径超出支持范围", "The SVG path exceeds supported limits."));
    result.push(out);
  }
  return result;
}
export const pathString = (segments) => segments.map((s) => s.join(" ")).join(" ");
export function transformPath(path, transform) {
  const p = svgpath(path).transform(transform) as ReturnType<typeof svgpath> & { err: string };
  if (p.err) throw Error(tr("SVG 变换无效", "Invalid SVG transform."));
  return p.toString();
}
export function pathBox(path) {
  const s = normalizedPath(path),
    coords = s
      .filter((v) => v.length > 1)
      .flatMap((v) => {
        const out: any[] = [];
        for (let i = 1; i < v.length; i += 2) out.push([v[i], v[i + 1]]);
        return out;
      });
  if (!coords.length) return { path: "", x: 0, y: 0, width: 1, height: 1 };
  const x = Math.min(...coords.map((p) => p[0])),
    y = Math.min(...coords.map((p) => p[1])),
    width = Math.max(1, ...coords.map((p) => p[0] - x)),
    height = Math.max(1, ...coords.map((p) => p[1] - y));
  return {
    path: transformPath(path, `translate(${-x} ${-y})`),
    x,
    y,
    width,
    height,
  };
}
export function pathBlob(path, sx = 1, sy = 1) {
  const commands = normalizedPath(transformPath(path, `scale(${sx} ${sy})`));
  const out = new Uint8Array(commands.reduce((sum, c) => sum + 1 + (c.length - 1) * 4, 0)),
    view = new DataView(out.buffer);
  let offset = 0;
  for (const c of commands) {
    out[offset++] = { Z: 0, M: 1, L: 2, C: 4 }[c[0]];
    for (const v of c.slice(1)) {
      view.setFloat32(offset, v, true);
      offset += 4;
    }
  }
  return out;
}
export function blobPath(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    out: any[] = [];
  let i = 0;
  while (i < bytes.length) {
    const command = bytes[i++],
      count = { 0: 0, 1: 2, 2: 2, 3: 4, 4: 6 }[command];
    if (count === undefined || i + count * 4 > bytes.length) return "";
    const s: any[] = [{ 0: "Z", 1: "M", 2: "L", 3: "Q", 4: "C" }[command]];
    for (let j = 0; j < count; j++, i += 4) s.push(view.getFloat32(i, true));
    out.push(s);
  }
  return pathString(out);
}
