import { mkdir, copyFile } from "node:fs/promises";
import { buildPlugin } from "@lumo/plugin-build";
const root = new URL("./dist/", import.meta.url);
await mkdir(root, { recursive: true });
for (const file of ["package.json", "lumo.plugin.json", "README.md", "preview.png"]) {
  await copyFile(new URL(file, import.meta.url), new URL(file, root));
}
await buildPlugin({
  root,
  entry: "../src/app.ts",
  styles: ["../src/style.less"],
  template: "../src/panel.html",
});
