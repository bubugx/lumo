import { buildPlugin } from "@lumo/plugin-build";

await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/app.tsx",
  styles: [
    "../../packages/ui/style.less",
    "src/hosting.less",
    "src/style.less",
    "src/workspace.less",
    "src/redesign.less",
  ],
  template: "src/panel.html",
});
