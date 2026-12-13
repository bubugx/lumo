// Reuse the original film's deterministic frame renderer and export settings.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(root, "exports/lumo-next");
const work = path.join(out, "work");
await fs.mkdir(work, { recursive: true });
const previous = await fs.readFile(path.join(root, "scripts/lumo-promo/canvas.js"), "utf8");
const helpers = previous.slice(0, previous.indexOf("  function opening(t)"));
const playback = previous.slice(
  previous.indexOf('  const cache = document.createElement("canvas");'),
);
assert(helpers.includes("function frame(") && playback.includes("window.renderPromo"));
let canvas =
  helpers + (await fs.readFile(path.join(root, "scripts/lumo-next/motion.js"), "utf8")) + playback;
canvas = canvas.replace(
  "builders[idx](t);",
  "builders[idx](t * [6,11,9,11,10,10,10,6,7][idx] / scenes[idx].duration);",
);
canvas = canvas.replaceAll("/ 1:29", "/ 0:50");
await fs.writeFile(path.join(work, "canvas.js"), canvas);

let source = await fs.readFile(path.join(root, "scripts/build-lumo-promo.mjs"), "utf8");
source = source.replace(/const root = .*?;/, `const root = ${JSON.stringify(root)};`);
source = source.replaceAll("exports/lumo-promo-v2", "exports/lumo-next");
source = source.replaceAll("scripts/lumo-promo/scenes.json", "scripts/lumo-next/scenes.json");
source = source.replaceAll("scripts/lumo-promo/canvas.js", "exports/lumo-next/work/canvas.js");
const assets = {
  mascot: "apps/desktop/assets/lumo-front.png",
  editorBefore: "exports/lumo-next/assets/editor-before.png",
  editorEdit: "exports/lumo-next/assets/editor-edit.png",
  editorSaved: "exports/lumo-next/assets/editor-saved.png",
  extensions: "exports/lumo-next/assets/extensions.png",
  workflow: "exports/lumo-next/assets/workflow.png",
  workflowLibrary: "exports/lumo-next/assets/workflow-library.png",
  inbox: "exports/lumo-next/assets/inbox.png",
  mobileInbox: "exports/lumo-next/assets/mobile-inbox.png",
};
const assetCode = Object.entries(assets)
  .map(([key, value]) => `${key}: data(${JSON.stringify(value)}),`)
  .join("\n");
const a = source.indexOf("const assets = {");
const b = source.indexOf("  qr: await QRCode.toDataURL", a);
assert(a >= 0 && b > a);
source = source.slice(0, a) + "const assets = {\n" + assetCode + "\n" + source.slice(b);
source = source.replaceAll(
  "Lumo-品牌宣传片-V2-89秒-1.6倍语速.mp4",
  "Lumo-能力进阶篇-50秒-1080p.mp4",
);
source = source.replaceAll("0:02 / 1:29", "0:02 / 0:50").replaceAll('max="89"', 'max="50"');
source = source.replaceAll("Lumo · 宣传片动画源", "Lumo · 能力进阶篇 / 动画源");
source = source.replaceAll(
  "title=Lumo V2 — 能力汇聚，经验积累，从想法到交付",
  "title=Lumo — 能力进阶篇：编码、工作流与任务收件箱",
);
source = source.replaceAll(
  "Mandarin narration at 1.6x the measured V1 mean rate. Actual product UI with animated demonstrations. Original electronic score.",
  "Mandarin neural narration. Actual production UI components and native extension screenshot with annotated workflow demonstrations. Original electronic score. Sequel to the Lumo brand campaign.",
);
const generated = path.join(work, "render.mjs");
await fs.writeFile(generated, source);
const child = spawn(process.execPath, [generated, ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
});
await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("exit", (code) => (code === 0 ? resolve() : reject(Error(`renderer exited ${code}`))));
});
