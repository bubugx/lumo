import { readdir, stat, readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, relative, join, posix } from "node:path";
import { gzipSync, brotliCompressSync } from "node:zlib";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const mode = args.find((arg) => !arg.startsWith("--")) || "current";
if (!/^[a-zA-Z0-9._-]+$/.test(mode))
  throw Error("报告名称只能包含字母、数字、点、下划线或横线");
const packArg = args.find((arg) => arg.startsWith("--packages="));
const packDirectory = packArg
  ? resolve(root, packArg.slice("--packages=".length))
  : null;
async function files(directory) {
  const list = [];
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(
    (error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  )) {
    if (entry.name === "downloads" || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) list.push(...(await files(path)));
    else if (entry.isFile()) list.push(path);
  }
  return list;
}
async function asset(path, directory) {
  const bytes = await readFile(path);
  return {
    path: relative(directory, path).split("\\").join("/"),
    bytes: bytes.length,
    ...(/\.(?:m?js|css|html|svg|json)$/.test(path)
      ? {
          gzip: gzipSync(bytes).length,
          brotli: brotliCompressSync(bytes).length,
        }
      : {}),
  };
}
function resourcePath(url, from, known) {
  if (/^(?:data:|https?:|\/\/)/.test(url)) return;
  const clean = url.split(/[?#]/)[0];
  const candidates = clean.startsWith("/")
    ? [clean.slice(1), clean.replace(/^\/(?:admin|mobile)\//, "")]
    : [posix.normalize(posix.join(posix.dirname(from), clean))];
  return candidates.find((path) => known.has(path));
}
async function frontend(directory) {
  const paths = await files(directory);
  if (!paths.length)
    return {
      status: "missing",
      totalBytes: null,
      initialBytes: null,
      files: [],
    };
  const assets = await Promise.all(paths.map((path) => asset(path, directory)));
  const known = new Set(assets.map((a) => a.path));
  const initial = new Set();
  const html = known.has("index.html")
    ? await readFile(join(directory, "index.html"), "utf8")
    : "";
  const queue = [
    ...html.matchAll(
      /(?:src|href)=["']([^"']+\.(?:m?js|css)(?:[?#][^"']*)?)["']/g,
    ),
  ]
    .map((match) => resourcePath(match[1], "index.html", known))
    .filter(Boolean);
  while (queue.length) {
    const path = queue.pop();
    if (initial.has(path)) continue;
    initial.add(path);
    if (!/\.m?js$/.test(path)) continue;
    const source = ts.createSourceFile(
      path,
      await readFile(join(directory, path), "utf8"),
      ts.ScriptTarget.Latest,
    );
    for (const node of source.statements)
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const dependency = resourcePath(node.moduleSpecifier.text, path, known);
        if (dependency) queue.push(dependency);
      }
  }
  return {
    status: "measured",
    totalBytes: assets.reduce((sum, a) => sum + a.bytes, 0),
    initialBytes: assets
      .filter((a) => initial.has(a.path))
      .reduce((sum, a) => sum + a.bytes, 0),
    initialGzipBytes: assets
      .filter((a) => initial.has(a.path))
      .reduce((sum, a) => sum + (a.gzip ?? a.bytes), 0),
    initialFiles: [...initial].sort(),
    files: assets.sort((a, b) => b.bytes - a.bytes),
  };
}
const frontends = {};
for (const name of ["desktop", "web", "admin", "mobile"])
  frontends[name] = await frontend(
    resolve(
      root,
      args
        .find((arg) => arg.startsWith(`--${name}=`))
        ?.slice(name.length + 3) || `apps/${name}/dist`,
    ),
  );
const plugins = {};
const pluginRoot = resolve(
  root,
  args.find((arg) => arg.startsWith("--plugins="))?.slice(10) || "plugins",
);
for (const entry of await readdir(pluginRoot, {
  withFileTypes: true,
})) {
  if (!entry.isDirectory()) continue;
  const directory = resolve(pluginRoot, entry.name);
  let pkg;
  try {
    pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") continue;
    throw error;
  }
  const paths = ["index.js", "panel.html"];
  const assets = await Promise.all(
    paths.map((path) => asset(join(directory, path), directory)),
  );
  let pack;
  if (packDirectory) {
    const filename =
      pkg.name.replace(/^@/, "").replace("/", "-") + "-" + pkg.version + ".tgz";
    pack = {
      path: relative(root, join(packDirectory, filename)),
      bytes: (await stat(join(packDirectory, filename))).size,
    };
  }
  plugins[entry.name] = {
    packageName: pkg.name,
    version: pkg.version,
    totalAssetBytes: assets.reduce((sum, a) => sum + a.bytes, 0),
    gzipAssetBytes: assets.reduce((sum, a) => sum + a.gzip, 0),
    largestAssetBytes: Math.max(...assets.map((a) => a.bytes)),
    pack,
    files: assets,
  };
}
const native = {};
for (const [platform, path] of Object.entries({
  local: "apps/desktop/src-tauri/target/release/lumo",
  "mac-arm64":
    "apps/desktop/src-tauri/target/aarch64-apple-darwin/release/lumo",
  "mac-x64": "apps/desktop/src-tauri/target/x86_64-apple-darwin/release/lumo",
  "windows-x64":
    "apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/lumo.exe",
})) {
  try {
    const info = await stat(resolve(root, path));
    native[platform] = {
      path,
      bytes: info.size,
      modifiedAt: info.mtime.toISOString(),
    };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
const appPath = "apps/desktop/src-tauri/target/release/bundle/macos/Lumo.app";
const appFiles = await files(resolve(root, appPath));
if (appFiles.length)
  native["local-app"] = {
    path: appPath,
    bytes: (await Promise.all(appFiles.map((path) => stat(path)))).reduce(
      (sum, info) => sum + info.size,
      0,
    ),
  };
const downloads = JSON.parse(
  await readFile(
    resolve(root, "apps/web/public/downloads/latest.json"),
    "utf8",
  ).catch((error) => {
    if (error.code === "ENOENT") return "{}";
    throw error;
  }),
);
const report = {
  at: new Date().toISOString(),
  mode,
  units: "bytes",
  notes:
    "Initial bytes include static JS imports and linked CSS, exclude lazy imports. gzip/Brotli are transfer estimates; native and packed archive bytes are measured separately. Native timestamps identify older builds. Historical downloads and build caches are excluded.",
  frontends,
  plugins,
  native,
  downloads,
};
await mkdir(resolve(root, "work/deploy"), { recursive: true });
const output = resolve(root, `work/deploy/bundle-${mode}.json`);
await writeFile(output, JSON.stringify(report, null, 2) + "\n");
console.log(
  JSON.stringify(
    {
      report: relative(root, output),
      frontends: Object.fromEntries(
        Object.entries(frontends).map(([key, value]) => [
          key,
          {
            status: value.status,
            totalBytes: value.totalBytes,
            initialBytes: value.initialBytes,
          },
        ]),
      ),
      plugins: Object.fromEntries(
        Object.entries(plugins).map(([key, value]) => [
          key,
          { assets: value.totalAssetBytes, packed: value.pack?.bytes },
        ]),
      ),
      native,
    },
    null,
    2,
  ),
);
