import { buildPlugin } from "@lumo/plugin-build";
await buildPlugin({
  root: new URL(".", import.meta.url),
  entry: "src/app.tsx",
  styles: ["../../packages/ui/style.less", "../../packages/team-view/style.less", "src/style.less"],
});
