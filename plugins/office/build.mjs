import { buildPlugin } from "@lumo/plugin-build";
await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/app.jsx",
  styles: ["../../packages/ui/style.css", "../../packages/team-view/style.css", "src/style.css"],
});
