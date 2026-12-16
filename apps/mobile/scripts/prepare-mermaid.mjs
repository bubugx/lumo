import { copyFile, mkdir } from "node:fs/promises";
const assets = new URL("../assets/", import.meta.url);
await mkdir(assets, { recursive: true });
// Native WebViews load the same local renderer as web; diagram text stays on the device.
await copyFile(
  new URL("mermaid.min.js", import.meta.resolve("mermaid")),
  new URL("mermaid-runtime.txt", assets),
);
