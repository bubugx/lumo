import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig(({ mode }) => ({
  envDir: "../..",
  resolve: { dedupe: ["react", "react-dom"] },
  ...(mode === "production"
    ? {
        define: {
          "import.meta.env.VITE_LUMO_API": JSON.stringify(
            process.env.VITE_LUMO_API || "same-origin",
          ),
        },
      }
    : {}),
  plugins: [react()],
  server: { fs: { allow: ["../.."] } },
}));
