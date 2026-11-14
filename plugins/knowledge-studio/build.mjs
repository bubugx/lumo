import { buildPlugin } from "@lumo/plugin-build";
await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/index.js",
  styles: [
    "../../packages/ui/style.css",
    "../../packages/document-editor/src/style.css",
  ],
  template: "src/panel.html",
});
