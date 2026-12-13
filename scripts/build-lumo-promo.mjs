import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import QRCode from "qrcode";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "exports/lumo-promo-v2"),
  work = path.join(out, "work");
fs.mkdirSync(work, { recursive: true });
const ffmpeg = process.env.LUMO_FFMPEG || "ffmpeg";
const mode = process.argv[2] || "render";
const scenes = JSON.parse(
  fs.readFileSync(path.join(root, "scripts/lumo-promo/scenes.json"), "utf8"),
);
const captions = JSON.parse(fs.readFileSync(path.join(out, "captions.json"), "utf8"));
const total = Number(scenes.reduce((a, s) => a + s.duration, 0).toFixed(3));
const mime = { ".png": "image/png", ".webp": "image/webp" };
function data(relative) {
  const p = path.join(root, relative);
  return `data:${mime[path.extname(p)]};base64,${fs.readFileSync(p).toString("base64")}`;
}
const assets = {
  mascot: data("apps/desktop/assets/lumo-front.png"),
  workbench: data("apps/web/public/screenshots/workbench-1440.webp"),
  knowledge: data("apps/web/public/screenshots/knowledge-1440.webp"),
  mobile: data("apps/web/public/screenshots/mobile-chat.webp"),
  design: data("scripts/lumo-promo/assets/design.webp"),
  requirements: data("scripts/lumo-promo/assets/requirements.webp"),
  requirementsGantt: data("scripts/lumo-promo/assets/requirements-gantt.webp"),
  memory: data("scripts/lumo-promo/assets/memory.webp"),
  notifications: data("scripts/lumo-promo/assets/notifications.webp"),
  agentplay: data("scripts/lumo-promo/assets/agentplay.webp"),
  qr: await QRCode.toDataURL("https://lumo.org.cn/download", {
    width: 304,
    margin: 1,
    errorCorrectionLevel: "M",
    color: { dark: "#26233b", light: "#ffffff" },
  }),
};
const design = fs.readFileSync(path.join(root, "scripts/lumo-promo/canvas.js"), "utf8");
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Lumo · 宣传片动画源</title><style>*{box-sizing:border-box}html,body{margin:0;background:#080b17;color:#e8e7f4;font-family:system-ui}main{width:min(100%,1600px);margin:auto}canvas{display:block;width:100%;height:auto}nav{display:flex;align-items:center;gap:20px;padding:24px 30px;background:#12152a}button{border:1px solid #726c9f;background:#24263e;color:white;border-radius:30px;padding:12px 25px;font-size:16px;cursor:pointer}input{flex:1;accent-color:#b3a2ff}span{font-variant-numeric:tabular-nums}p{color:#8e94af;padding:0 30px;font-size:14px}</style></head><body><main><canvas width="1920" height="1080"></canvas><nav><button id="play">▶ 播放</button><input id="seek" type="range" min="0" max="89" value="2.3" step="0.01"><span id="time">0:02 / 1:29</span></nav><p>动画源预览 · 真实产品截图配合流程动画 · 中文旁白与原创电子配乐</p></main><audio src="soundtrack.m4a" preload="auto"></audio><script>window.PROMO=${JSON.stringify({ assets, scenes, captions }).replaceAll("</script", "<\\/script")};\n${design}</script></body></html>`;
const sourceFile = path.join(out, "motion-source.html");
fs.writeFileSync(sourceFile, html);
const browser = await chromium.launch({
  headless: true,
  channel: "chrome",
  args: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
});
const page = await browser.newPage({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
});
await page.goto(pathToFileURL(sourceFile).href);
await page.evaluate(() => window.promoReady);
let shotStart = 0;
for (const [i, scene] of scenes.entries()) {
  const t = shotStart + Math.min(scene.duration * 0.62, 5.5);
  shotStart += scene.duration;
  const png = await page.evaluate((t) => window.renderPromo(t, "png"), t);
  fs.writeFileSync(
    path.join(out, `scene-${String(i + 1).padStart(2, "0")}.png`),
    Buffer.from(png, "base64"),
  );
}
const poster = await page.evaluate(() => window.renderPromo(3.2, "png"));
fs.writeFileSync(path.join(out, "lumo-promo-poster.png"), Buffer.from(poster, "base64"));
console.log("Storyboard and animation source ready.");
if (mode !== "stills") {
  const output = path.join(work, "picture.mp4");
  const proc = spawn(
    ffmpeg,
    [
      "-hide_banner",
      "-loglevel",
      "warning",
      "-y",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "-framerate",
      "30",
      "-i",
      "pipe:0",
      "-an",
      "-vf",
      "scale=in_color_matrix=bt601:out_color_matrix=bt709:in_range=full:out_range=limited,format=yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "17",
      "-pix_fmt",
      "yuv420p",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-colorspace",
      "bt709",
      "-movflags",
      "+faststart",
      output,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  let err = "";
  proc.stderr.on("data", (x) => {
    err = (err + x.toString()).slice(-6000);
  });
  const completed = new Promise((resolve, reject) => {
    proc.on("error", reject);
    proc.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(err))));
  });
  const count = Math.round(total * 30),
    started = Date.now();
  for (let f = 0; f < count; f++) {
    const jpeg = await page.evaluate((t) => window.renderPromo(t), f / 30);
    if (!proc.stdin.write(Buffer.from(jpeg, "base64"))) await once(proc.stdin, "drain");
    if (f % 150 === 0)
      console.log(
        `Rendering ${(f / 30).toFixed(0)}/${total}s · ${Math.round((Date.now() - started) / 1000)}s elapsed`,
      );
  }
  proc.stdin.end();
  await completed;
  await new Promise((resolve, reject) => {
    const p = spawn(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "warning",
        "-y",
        "-i",
        output,
        "-i",
        path.join(out, "soundtrack.m4a"),
        "-map",
        "0:v",
        "-map",
        "1:a",
        "-c:v",
        "copy",
        "-c:a",
        "copy",
        "-metadata",
        "title=Lumo V2 — 能力汇聚，经验积累，从想法到交付",
        "-metadata",
        "comment=Mandarin narration at 1.6x the measured V1 mean rate. Actual product UI with animated demonstrations. Original electronic score.",
        "-t",
        String(total),
        "-movflags",
        "+faststart",
        path.join(out, "Lumo-品牌宣传片-V2-89秒-1.6倍语速.mp4"),
      ],
      { stdio: "inherit" },
    );
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`mux failed: ${code}`))));
  });
  console.log("Final video ready.");
}
await browser.close();
