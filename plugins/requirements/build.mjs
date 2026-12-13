import { buildPlugin } from "@lumo/plugin-build";
await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/app.tsx",
  styles: [
    "../../packages/ui/style.less",
    "src/style.less",
    "../../packages/document-editor/src/style.less",
    "src/redesign.less",
  ],
});
