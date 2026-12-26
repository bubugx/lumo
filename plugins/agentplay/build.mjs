import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { assertManifest, compileStyles, minifyCss, writePluginAssets } from "@lumo/plugin-build";
const root = new URL(".", import.meta.url);
await assertManifest(root);
execFileSync(
  process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  ["--dir", "viewer", "run", "build"],
  { cwd: root, stdio: "inherit", shell: process.platform === "win32" },
);
const worker = await build({
  entryPoints: [fileURLToPath(new URL("browser/worker.ts", root))],
  bundle: true,
  format: "iife",
  platform: "browser",
  minify: true,
  write: false,
});
const assets = {};
for (const name of readdirSync(new URL("viewer/public/demo/", root)))
  assets["/demo/" + name] = JSON.parse(
    readFileSync(new URL("viewer/public/demo/" + name, root), "utf8"),
  );
const bootstrap = await build({
  stdin: {
    contents: `import {install} from './browser/bootstrap.ts';install(${JSON.stringify(worker.outputFiles[0].text)},${JSON.stringify(assets)});`,
    resolveDir: fileURLToPath(root),
  },
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
});
const dist = new URL("viewer/dist/", root),
  html = readFileSync(new URL("index.html", dist), "utf8"),
  entry = html.match(/src="\.\/([^" ]+\.js)"/)[1];
const viewer = await build({
  entryPoints: [fileURLToPath(new URL(entry, dist))],
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
});
let css = "";
for (const name of readdirSync(new URL("assets/", dist)))
  if (name.endsWith(".css")) css += readFileSync(new URL("assets/" + name, dist), "utf8");
css = css.replace(/url\(([^)]+)\)/g, (all, path) => {
  const clean = path.replace(/["']/g, "");
  if (clean.startsWith("data:")) return all;
  // Vite CSS lives beside the fonts in assets/, and references them relatively.
  // A missing font is a build error, not an invalid src:none rule in the release.
  const bytes = readFileSync(new URL(clean, new URL("assets/", dist)));
  return `url(data:font/woff2;base64,${bytes.toString("base64")})`;
});
css = await minifyCss(css + "\n" + (await compileStyles(root, ["../../packages/ui/plugin.less"])));
const panel = `<style>html,body,#root{height:100%;margin:0;padding:0}*{box-sizing:border-box}${css}</style><div id="root"><div style="height:100%;display:grid;place-items:center" role="status" aria-label="Loading Session Explorer"><svg width="28" height="28" viewBox="0 0 28 28" style="animation:lumo-spin 1s linear infinite"><circle cx="14" cy="14" r="11" fill="none" stroke="currentColor" stroke-width="3" stroke-dasharray="45 24"/></svg></div></div><style>@keyframes lumo-spin{to{transform:rotate(360deg)}}</style>`;
const logo =
  "data:image/svg+xml;base64," + readFileSync(new URL("icon.svg", root)).toString("base64");
const script =
  bootstrap.outputFiles[0].text +
  "\n" +
  viewer.outputFiles[0].text.replaceAll("entelligence-logo.svg", logo);
await writePluginAssets(root, { "panel.html": panel, "index.js": script });
console.log("JavaScript sandbox bundle:", Buffer.byteLength(script), "bytes");

writeFileSync(
  new URL("VIEWER_LICENSES.txt", root),
  Buffer.concat([
    readFileSync(new URL("THIRD_PARTY_LICENSES.txt", dist)),
    Buffer.from("\n\n@noble/hashes 2.0.1 (MIT)\n"),
    readFileSync(new URL("../../node_modules/@noble/hashes/LICENSE", root)),
  ]),
);
