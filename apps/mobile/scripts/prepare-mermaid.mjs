import { mkdir, readFile, writeFile } from "node:fs/promises";

const assets = new URL("../assets/", import.meta.url);
const runtime = await readFile(new URL("mermaid.min.js", import.meta.resolve("mermaid")), "utf8");
const browserExport = /globalThis\["mermaid"\] = globalThis\.(\w+\["mermaid"\]\.default);\s*$/;
if (!browserExport.test(runtime)) throw new Error("Unexpected Mermaid browser bundle export");

await mkdir(assets, { recursive: true });
await Promise.all([
  writeFile(new URL("mermaid-runtime.txt", assets), runtime),
  // Export the standalone browser build from a single lazy Metro module.
  writeFile(
    new URL("mermaid-runtime.mjs", assets),
    runtime.replace(browserExport, "export default $1;\n"),
  ),
]);
