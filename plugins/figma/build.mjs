import { buildPlugin } from "@lumo/plugin-build";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const worker = await build({
  absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
  entryPoints: ["src/import-worker.js"],
  bundle: true,
  write: false,
  format: "iife",
  target: "safari16",
  minify: true,
  legalComments: "eof",
});
await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/studio.jsx",
  styles: ["../../packages/ui/style.css"],
  template: "src/panel.html",
  define: {
    __DESIGN_IMPORT_WORKER__: JSON.stringify(worker.outputFiles[0].text),
  },
});
