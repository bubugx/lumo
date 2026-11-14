import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { unlink } from "node:fs/promises";
import { resolve } from "node:path";
export default defineConfig({
  envDir: "../..",
  resolve: { dedupe: ["react", "react-dom"] },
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
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: { target: "es2022", chunkSizeWarningLimit: 1000 },
});
