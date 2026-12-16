import { transform } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sources = [
  ["browser-events", "js"],
  ["browser-navigation", "js"],
  ["browser-mirror", "js"],
  ["browser-picker", "js"],
  ["browser-tools", "js"],
  ["computer_tools/macos", "js"],
  ["editor_extensions/launcher", "cjs"],
  ["editor_extensions/extension", "cjs"],
  ["editor_extensions/sidebar", "js"],
  ["editor_extensions/terminal-layout", "js"],
  ["editor_extensions/dock-layout", "js"],
  ["editor_extensions/hover-layout", "js"],
  ["editor_extensions/edit-shortcut", "js"],
  ["editor_extensions/visual-probe", "js"],
  ["editor_extensions/inspect", "js"],
  ["editor_extensions/webview-layout", "js"],
];

export async function compileNativeScript(name) {
  const root = fileURLToPath(new URL("../src-tauri/src/", import.meta.url));
  const entry = sources.find(([source]) => source === name);
  if (!entry) throw Error(`Unknown native script: ${name}`);
  const sourcefile = resolve(root, `${name}.ts`);
  return (
    await transform(await readFile(sourcefile, "utf8"), {
      loader: "ts",
      sourcefile,
      target: "es2022",
      minify: false,
      ...(entry[1] === "cjs" ? { format: "cjs", platform: "node" } : {}),
    })
  ).code;
}

// Rust embeds compiled scripts because WebKit, JXA and VS Code cannot execute TypeScript.
export async function buildNativeScripts(output) {
  for (const [name, extension] of sources) {
    const code = await compileNativeScript(name);
    const destination = resolve(output, `${name}.${extension}`);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, code);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error("Usage: node build-native-scripts.mjs <output-directory>");
  await buildNativeScripts(resolve(process.argv[2]));
}
