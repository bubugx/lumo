import { buildPlugin } from "@lumo/plugin-build";

await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/app.jsx",
  styles: ["../../packages/ui/style.css", "src/hosting.css", "src/style.css", "src/workspace.css"],
  template: "src/panel.html",
});
