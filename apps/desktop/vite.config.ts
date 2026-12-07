import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export default defineConfig(({ mode }) => ({
  ...(mode === "production"
    ? {
        define: {
          "import.meta.env.VITE_LUMO_API": JSON.stringify(
            process.env.VITE_LUMO_API || "https://lumo.org.cn",
          ),
        },
      }
    : {}),
  envDir: "../..",
  resolve: {
    dedupe: ["react", "react-dom"],
    // Its browser export uses document.createElement at module scope, which
    // cannot run in a Worker. The standard entry decodes via a static table.
    alias: { "decode-named-character-reference": require.resolve("decode-named-character-reference") },
  },
  plugins: [
    react(),
    {
      name: "native-model-single-copy",
      async closeBundle() {
        // The native load_companion command already embeds these exact bytes.
        // Keep the public model for browser preview builds, omit only the duplicate in native bundles.
        if (
          process.env.TAURI_ENV_PLATFORM ||
          process.env.TAURI_ENV_TARGET_TRIPLE
        )
          await unlink(
            resolve(import.meta.dirname, "dist/mascot/lumo.glb"),
          ).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          });
      },
    },
  ],
  clearScreen: false,
  server: { port: Number(process.env.LUMO_DESKTOP_DEV_PORT ?? 1420) },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: { target: "es2022", chunkSizeWarningLimit: 1000 },
}));
