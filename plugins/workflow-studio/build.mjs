import { buildPlugin } from "@lumo/plugin-build";

await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/index.tsx",
  styles: ["../../packages/ui/style.less", "src/style.less", "src/redesign.less"],
  template: "src/panel.html",
});
