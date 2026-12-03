import { buildPlugin } from "@lumo/plugin-build";

await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/index.jsx",
  styles: ["../../packages/ui/style.css", "src/style.css"],
  template: "src/panel.html",
});
