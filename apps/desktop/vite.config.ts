import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export default defineConfig({
  envDir: "../..",
  resolve: {
    dedupe: ["react", "react-dom"],
    // Its browser export uses document.createElement at module scope, which
    // cannot run in a Worker. The standard entry decodes via a static table.
    alias: {
      "decode-named-character-reference": require.resolve("decode-named-character-reference"),
    },
  },
  plugins: [
    react(),
    {
      name: "monaco-style-nonce",
      enforce: "pre",
      transform(source, id) {
        const file = id.split("?")[0].replaceAll("\\", "/");
        if (
          !file.endsWith("/monaco-editor/esm/vs/base/browser/domStylesheets.js") &&
          !file.endsWith("/monaco-editor/esm/vs/base/browser/ui/contextview/contextview.js")
        )
          return;
        // These are Monaco's dynamic theme and context-menu style factories.
        const marker = "const style = document.createElement('style');";
        if (!source.includes(marker)) throw Error("Monaco style factory changed");
        return source.replace(
          marker,
          marker +
            `
          const nonce = document.querySelector('meta[name="lumo-plugin-style-nonce"]')?.content;
          if (nonce) style.nonce = nonce;
        `,
        );
      },
    },
    {
      name: "native-model-single-copy",
      async closeBundle() {
        // The native load_companion command already embeds these exact bytes.
        // Keep the public model for browser preview builds, omit only the duplicate in native bundles.
        if (process.env.TAURI_ENV_PLATFORM || process.env.TAURI_ENV_TARGET_TRIPLE)
          await unlink(resolve(import.meta.dirname, "dist/mascot/lumo.glb")).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code !== "ENOENT") throw error;
            },
          );
      },
    },
  ],
  optimizeDeps: { entries: ["index.html"], exclude: ["monaco-editor"] },
  clearScreen: false,
  server: {
    port: Number(process.env.LUMO_DESKTOP_DEV_PORT ?? 1420),
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: { target: "es2022", chunkSizeWarningLimit: 1000 },
});
