import contract from "@lumo/protocol/plugin-contract" with { type: "json" };
import { build, transform } from "esbuild";
import type { Plugin } from "esbuild";
import less from "less";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const repository = fileURLToPath(new URL("../../", import.meta.url));
export const PLUGIN_ASSET_LIMIT = contract.limits.assetBytes;

export async function assertManifest(root: URL) {
  const [manifest, pkg] = await Promise.all([
    readFile(new URL("lumo.plugin.json", root), "utf8").then(JSON.parse),
    readFile(new URL("package.json", root), "utf8").then(JSON.parse),
  ]);
  if (!isDeepStrictEqual(manifest, pkg.lumo?.manifest))
    throw Error("package.json 与 lumo.plugin.json 的插件清单不一致");
  return manifest;
}

export async function minifyCss(css: string) {
  return (
    await transform(css, {
      loader: "css",
      minify: true,
      target: "safari16",
      legalComments: "eof",
    })
  ).code.trim();
}

async function compileStyle(filename: string) {
  return less.render(await readFile(filename, "utf8"), {
    filename,
    javascriptEnabled: false,
    math: "parens-division",
    rewriteUrls: "all",
  });
}

export async function compileStyles(root: URL, styles: string[]) {
  const compiled = await Promise.all(
    styles.map(async (style) => (await compileStyle(fileURLToPath(new URL(style, root)))).css),
  );
  return compiled.join("\n");
}

/** QA bundles use esbuild directly, so they need the same Less compilation as Vite. */
export function lessPlugin(): Plugin {
  return {
    name: "lumo-less",
    setup(builder) {
      builder.onResolve({ filter: /\.less\?(?:inline|raw)$/ }, async (args) => {
        const result = await builder.resolve(args.path.replace(/\?(?:inline|raw)$/, ""), {
          resolveDir: args.resolveDir,
          kind: args.kind,
        });
        return result.errors.length
          ? { errors: result.errors }
          : { path: result.path, namespace: "lumo-less-inline" };
      });
      builder.onLoad({ filter: /\.less$/ }, async ({ path, namespace }) => {
        const result = await compileStyle(path);
        return {
          contents: result.css,
          loader: namespace === "lumo-less-inline" ? "text" : "css",
          resolveDir: dirname(path),
          watchFiles: [path, ...result.imports],
        };
      });
    },
  };
}

/** Validate every generated asset before replacing any output. The sandbox
 * embeds these files into srcdoc, so network-based chunk loading is unsuitable. */
export async function writePluginAssets(root: URL, assets: Record<string, string>) {
  for (const [name, text] of Object.entries(assets))
    if (Buffer.byteLength(text) > PLUGIN_ASSET_LIMIT)
      throw Error(`${name} 超过宿主单文件 2 MiB 限制`);
  for (const [name, text] of Object.entries(assets)) await writeFile(new URL(name, root), text);
}

/** One production contract for the independently distributed iframe plugins. */
export async function buildPlugin({
  root,
  entry,
  styles = [],
  template,
  define = {},
}: {
  root: URL;
  entry: string;
  styles?: string[];
  template?: string;
  define?: Record<string, string>;
}) {
  const manifest = await assertManifest(root);
  const require = createRequire(new URL("package.json", root));
  const result = await build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: [entry],
    bundle: true,
    plugins: [lessPlugin()],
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
    (await compileStyles(root, styles)) +
      "\n" +
      (await compileStyles(new URL("../ui/", import.meta.url), ["plugin.less"])),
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
