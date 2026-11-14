import { buildPlugin } from "@lumo/plugin-build";
await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/app.jsx",
  styles: [
    "../../packages/ui/style.css",
    "src/style.css",
    "../../packages/document-editor/src/style.css",
  ],
});
