import { buildPlugin } from "@lumo/plugin-build";
await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/index.ts",
  styles: [
    "../../packages/ui/style.less",
    "../../packages/document-editor/src/style.less",
    "src/style.less",
    "src/redesign.less",
  ],
  template: "src/panel.html",
});
