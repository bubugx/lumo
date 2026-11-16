import { call } from "./bridge";

const types: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  csv: "text/csv",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
};
function base64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}
/** Build a read-only portable page for an encrypted mobile transfer. Native
 * reads still enforce the workspace boundary. Never publish a local server URL. */
export async function portableHTML(cwd: string, path: string, content: string) {
  if (
    !/<(?:link|script|img|video|audio|source|style)\b[^>]*(?:src|href)|url\s*\(|fetch\s*\(|import\s*[(']/i.test(
      content,
    )
  )
    return {
      data: base64(content),
      bytes: new TextEncoder().encode(content).length,
    };
  const root = cwd.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  const relative = path.replaceAll("\\", "/").startsWith(root)
    ? path.slice(root.length)
    : path;
  const origin = "https://lumo-preview.invalid/";
  const page = new URL(relative.replace(/^\//, ""), origin);
  if (new TextEncoder().encode(content).length > 4 * 1024 * 1024)
    throw Error("HTML 文件超过 4 MB，请在电脑端查看");
  let total = 0,
    count = 0,
    expanded = 0;
  const bounded = (value: string) => {
    expanded += value.length;
    if (expanded > 20 * 1024 * 1024)
      throw Error("网页展开后的资源过大，请在电脑端查看");
    return value;
  };
  const cache = new Map<string, Promise<string>>();
  const resource = async (
    raw: string,
    parent: URL,
    ancestors: Set<string>,
  ): Promise<string> => {
    if (!raw || /^(?:https?:|data:|blob:|#|\/\/)/i.test(raw)) return raw;
    const url = new URL(raw, parent);
    const name = decodeURIComponent(url.pathname).slice(1);
    const ext = name.split(".").pop()?.toLowerCase() || "";
    if (
      !types[ext] ||
      name.split("/").some((part) => part.startsWith(".") || part.includes(":"))
    )
      throw Error(`网页资源不支持预览：${name}`);
    if (ancestors.has(name))
      throw Error(`网页包含循环依赖，请下载查看：${name}`);
    if (cache.has(name)) return bounded(await cache.get(name)!);
    if (++count > 150) throw Error("网页引用的本地资源过多，请下载查看");
    const promise = (async () => {
      const file = await call<{ data: string; bytes: number }>(
        "read_workspace_asset",
        { cwd, path: name },
      );
      total += file.bytes;
      if (total > 12 * 1024 * 1024)
        throw Error("网页资源超过 12 MB，请在电脑端查看");
      let data = file.data;
      const next = new Set(ancestors).add(name);
      if (ext === "css" || ext === "js" || ext === "mjs") {
        let text = new TextDecoder().decode(
          Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
        );
        if (ext === "css") {
          text = await replaceAsync(
            text,
            /url\(\s*(['"]?)([^'"\s)]+)\1\s*\)/gi,
            async (m) => `url("${await resource(m[2], url, next)}")`,
          );
          text = await replaceAsync(
            text,
            /@import\s+(['"])([^'"]+)\1/gi,
            async (m) => `@import "${await resource(m[2], url, next)}"`,
          );
        } else {
          text = await script(text, url, next);
        }
        data = base64(text);
      }
      return `data:${types[ext]};base64,${data}${url.hash}`;
    })();
    cache.set(name, promise);
    return bounded(await promise);
  };
  const script = (text: string, parent: URL, ancestors: Set<string>) =>
    replaceAsync(
      text,
      /(\b(?:from\s*|import\s*\(\s*|import\s*|fetch\s*\(\s*|new URL\s*\(\s*))(['"])([^'"]+)\2/g,
      async (m) =>
        `${m[1]}${m[2]}${await resource(m[3], parent, ancestors)}${m[2]}`,
    );
  const doc = new DOMParser().parseFromString(content, "text/html");
  doc
    .querySelectorAll('base,meta[http-equiv="Content-Security-Policy" i]')
    .forEach((el) => el.remove());
  for (const el of doc.querySelectorAll(
    "[src],[href],[poster],[srcset],style,[style],script",
  )) {
    for (const attr of [
      "src",
      "poster",
      ...(el.tagName === "LINK" ? ["href"] : []),
    ]) {
      const raw = el.getAttribute(attr);
      if (raw) el.setAttribute(attr, await resource(raw, page, new Set()));
    }
    if (el.tagName === "SCRIPT" && !el.hasAttribute("src") && el.textContent)
      el.textContent = await script(el.textContent, page, new Set());
    if (
      el.hasAttribute("srcset") &&
      !el.getAttribute("srcset")!.includes("data:")
    ) {
      const items = [];
      for (const item of el.getAttribute("srcset")!.split(",")) {
        const [src, ...descriptor] = item.trim().split(/\s+/);
        items.push(
          [await resource(src, page, new Set()), ...descriptor].join(" "),
        );
      }
      el.setAttribute("srcset", items.join(", "));
    }
    const css =
      el.tagName === "STYLE" ? el.textContent : el.getAttribute("style");
    if (css) {
      const text = await replaceAsync(
        css,
        /url\(\s*(['"]?)([^'"\s)]+)\1\s*\)/gi,
        async (m) => `url("${await resource(m[2], page, new Set())}")`,
      );
      if (el.tagName === "STYLE") el.textContent = text;
      else el.setAttribute("style", text);
    }
  }
  const html = "<!DOCTYPE html>" + doc.documentElement.outerHTML;
  return { data: base64(html), bytes: new TextEncoder().encode(html).length };
}
async function replaceAsync(
  text: string,
  pattern: RegExp,
  replace: (match: RegExpMatchArray) => Promise<string>,
) {
  const matches = [...text.matchAll(pattern)],
    values = await Promise.all(matches.map(replace));
  let index = 0;
  return text.replace(pattern, () => values[index++]);
}
