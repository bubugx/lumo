import contract from "@lumo/protocol/plugin-contract" with { type: "json" };
import { build, transform } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const repository = fileURLToPath(new URL("../../", import.meta.url));
export const PLUGIN_ASSET_LIMIT = contract.limits.assetBytes;

export async function assertManifest(root) {
  const [manifest, pkg] = await Promise.all([
    readFile(new URL("lumo.plugin.json", root), "utf8").then(JSON.parse),
    readFile(new URL("package.json", root), "utf8").then(JSON.parse),
  ]);
  if (!isDeepStrictEqual(manifest, pkg.lumo?.manifest))
    throw Error("package.json 与 lumo.plugin.json 的插件清单不一致");
  return manifest;
}

export async function minifyCss(css) {
  return (
    await transform(css, {
      loader: "css",
      minify: true,
      target: "safari16",
      legalComments: "eof",
    })
  ).code.trim();
}

/** Validate every generated asset before replacing any output. The sandbox
 * embeds these files into srcdoc, so network-based chunk loading is unsuitable. */
export async function writePluginAssets(root, assets) {
  for (const [name, text] of Object.entries(assets))
    if (Buffer.byteLength(text) > PLUGIN_ASSET_LIMIT)
      throw Error(`${name} 超过宿主单文件 2 MiB 限制`);
  for (const [name, text] of Object.entries(assets))
    await writeFile(new URL(name, root), text);
}

/** One production contract for the independently distributed iframe plugins. */
export async function buildPlugin({
  root,
  entry,
  styles = [],
  template,
  define = {},
}) {
  const manifest = await assertManifest(root);
  const require = createRequire(new URL("package.json", root));
  const result = await build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: [entry],
    bundle: true,
    jsx: "automatic",
    format: "iife",
    platform: "browser",
    target: "safari16",
    outfile: "index.js",
    write: false,
    metafile: true,
    minify: true,
    legalComments: "eof",
    define: { "process.env.NODE_ENV": '"production"', ...define },
    alias: {
      react: dirname(require.resolve("react/package.json")),
      "react-dom": dirname(require.resolve("react-dom/package.json")),
    },
  });
  const css = await minifyCss(
    (
      await Promise.all(
        styles.map((url) => readFile(new URL(url, root), "utf8")),
      )
    ).join("\n"),
  );
  const panel = template
    ? await readFile(new URL(template, root), "utf8")
    : '<div id="root"></div>';
  await writePluginAssets(root, {
    "index.js": result.outputFiles[0].text,
    "panel.html": `<style data-lumo-ui>${css}</style>\n${panel}`,
  });
  const output = resolve(repository, "work/bundle-meta", manifest.id);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(`${output}.json`, JSON.stringify(result.metafile, null, 2));
}
