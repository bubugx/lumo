import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { Parser } from "tar";
import contract from "@lumo/protocol/plugin-contract" with { type: "json" };

export const pluginPermissions = contract.permissions;
const invalid = (message) =>
  Object.assign(new Error(message), { statusCode: 400 });
const safePath = (path) =>
  typeof path === "string" &&
  path.length > 0 &&
  !/[:\\]/.test(path) &&
  path.split("/").every((p) => p && p !== "." && p !== "..");

/** Both publication entry points validate the same inert archive. Ownership and
 * release transactions belong to their respective application services. */
export async function verifyPluginArchive(bytes, expectedManifest) {
  if (bytes.length > contract.limits.archiveBytes)
    throw invalid("插件安装包超过 12 MB");
  const entries = new Map();
  const images = new Map();
  let manifest,
    metadata,
    expanded = 0,
    count = 0;
  const parser = new Parser({
    onReadEntry(entry) {
      const parts = entry.path.split("/");
      const path = parts.slice(1).join("/").replace(/\/$/, "");
      if (++count > contract.limits.entries) {
        entry.resume();
        parser.abort(invalid(`插件包超过 ${contract.limits.entries} 个条目`));
        return;
      }
      if (
        (expanded += entry.size) > contract.limits.expandedBytes ||
        parts[0] !== "package" ||
        (path && !safePath(path)) ||
        !["File", "Directory"].includes(entry.type) ||
        entries.has(path)
      ) {
        entry.resume();
        parser.abort(invalid("插件包包含无效路径、重复条目、链接或超大文件"));
        return;
      }
      entries.set(path, { size: entry.size, type: entry.type });
      if (["lumo.plugin.json", "package.json"].includes(path)) {
        if (entry.size > contract.limits.manifestBytes) {
          entry.resume();
          parser.abort(invalid("插件清单过大"));
          return;
        }
        const pieces = [];
        entry.on("data", (piece) => pieces.push(piece));
        entry.on("end", () => {
          try {
            const value = JSON.parse(Buffer.concat(pieces).toString("utf8"));
            if (path === "lumo.plugin.json") manifest = value;
            else metadata = value;
          } catch {
            parser.abort(invalid("插件清单不是有效 JSON"));
          }
        });
      } else if (/\.(svg|png|jpe?g|webp)$/.test(path) && entry.size <= contract.limits.iconBytes) {
        const pieces = [];
        entry.on("data", (piece) => pieces.push(piece));
        entry.on("end", () => images.set(path, Buffer.concat(pieces)));
      } else entry.resume();
    },
  });
  await new Promise((resolve, reject) => {
    parser.on("error", reject);
    parser.on("end", resolve);
    Readable.from(bytes).pipe(parser);
  });
  if (
    !manifest ||
    (expectedManifest && !isDeepStrictEqual(manifest, expectedManifest))
  )
    throw invalid("npm 元数据与包内 lumo.plugin.json 必须完全一致");
  if (
    manifest.apiVersion !== contract.apiVersion ||
    manifest.runtime !== undefined
  )
    throw invalid("插件 API 版本或外部运行环境无效");
  if (
    !Array.isArray(manifest.permissions) ||
    manifest.permissions.some((p) => !pluginPermissions.includes(p))
  )
    throw invalid("包含不支持的插件权限");
  for (const field of ["entry", "panel", "icon"]) {
    const path = manifest[field];
    if (path === undefined) continue;
    const entry = entries.get(path);
    const limit =
      field === "icon" ? contract.limits.iconBytes : contract.limits.assetBytes;
    if (
      !safePath(path) ||
      !entry ||
      entry.type !== "File" ||
      entry.size > limit
    )
      throw invalid(`插件缺少有效的 ${field} 文件或超过大小限制`);
    if (field === "icon" && !/\.(svg|png|jpe?g|webp)$/.test(path))
      throw invalid("插件图标格式无效");
  }
  if (!manifest.entry && !manifest.panel)
    throw invalid("插件需要 entry 或 panel");
  if (
    manifest.contributes !== undefined &&
    (!manifest.contributes ||
      typeof manifest.contributes !== "object" ||
      Array.isArray(manifest.contributes))
  )
    throw invalid("contributes 必须是对象");
  for (const surface of ["sidebar", "tool"]) {
    const item = manifest.contributes?.[surface];
    if (
      item &&
      (!manifest.panel ||
        !/^[-a-zA-Z0-9_.]{1,80}$/.test(item.id || "") ||
        typeof item.label !== "string" ||
        !item.label.trim() ||
        Buffer.byteLength(item.label) > 80)
    )
      throw invalid(`无效的 ${surface} 入口`);
  }
  const mime = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
  const icon = images.get(manifest.icon);
  const iconData = icon ? `data:${mime[manifest.icon.split(".").at(-1)]};base64,${icon.toString("base64")}` : null;
  return { manifest, metadata, iconData };
}
