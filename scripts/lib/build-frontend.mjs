import { build as esbuild } from "esbuild";
import { compileStyles, lessPlugin } from "@lumo/plugin-build";

export function build(options) {
  return esbuild({
    ...options,
    loader: { ".png": "dataurl", ".webp": "dataurl", ...options.loader },
    plugins: [lessPlugin(), ...(options.plugins || [])],
  });
}

export function readStyles(...styles) {
  return compileStyles(new URL("../../", import.meta.url), styles);
}
