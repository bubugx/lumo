import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import assert from "node:assert/strict";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(root, "exports/lumo-next");
const scenes = JSON.parse(
  await fs.readFile(path.join(root, "scripts/lumo-next/scenes.json"), "utf8"),
);
const titles = [
  "品牌承接 · 能力继续进化",
  "内置文件工作台直接编码",
  "VS Code 扩展安装与管理",
  "通过对话或画布编排工作流",
  "保存、管理与引用复用流程",
  "多来源任务汇入收件箱",
  "确认发起、状态跟进与手机处理",
  "从接收到交付的连续工作链路",
  "品牌收束与下载引导",
];
let start = 0;
const timeline = scenes.map((s, i) => {
  const item = { id: s.id, title: titles[i], start, end: start + s.duration, voice: s.voice };
  start += s.duration;
  return item;
});
assert(Math.abs(start - 50) < 0.001);
const stamp = (t) =>
  `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
await fs.writeFile(path.join(out, "feature-timeline.json"), JSON.stringify(timeline, null, 2));
const rows = timeline.map((s) => `| ${stamp(s.start)}–${stamp(s.end)} | ${s.title} |`).join("\n");
const voices = timeline.map((s) => `### ${s.title}\n\n${s.voice}`).join("\n\n");
await fs.writeFile(
  path.join(out, "Lumo-能力进阶篇-分镜与旁白.md"),
  `# Lumo · 能力进阶篇

50 秒 · 1920 × 1080 · 30 fps · 16:9 · 中文男声 · 中文字幕 · 原创电子配乐

作为 Lumo 整体品牌推广视频的能力补充，承接“把想法交给 Lumo”与“少一点切换，多一点创造”的主线，集中展示内置编码与 VS Code 扩展、工作流规范化执行、任务收件箱。

## 分镜

| 时间 | 内容 |
| --- | --- |
${rows}

## 完整旁白

${voices}

## 画面与声音

沿用原宣传片 V2 的深紫蓝、薄荷色点缀、网格与轨道光点，以及 Lumo 吉祥物和片尾下载二维码。中文男声使用相同合成声线与固定时间伸缩系数，保持 V2 的利落讲解节奏。配乐沿用原片电子合成逻辑，按本片 50 秒重新编排并为旁白让位。

文件编辑画面为当前生产组件搭配隔离演示数据，实际操作编辑与保存；工作流、收件箱和手机画面为真实产品组件截图，扩展画面为原生运行环境的 Vue 扩展详情。汇聚、引用、审查返工与状态路径为注明的动画示意，任务与代码为演示内容。

收件箱接收提案，确认后才发起执行；发起与完成为不同状态。VS Code 扩展按需安装，片中不承诺所有扩展兼容。
`,
);
await fs.copyFile(path.join(out, "lumo-promo.srt"), path.join(out, "Lumo-能力进阶篇.srt"));
await fs.copyFile(
  path.join(out, "lumo-promo-poster.png"),
  path.join(out, "Lumo-能力进阶篇-封面.png"),
);
const sources = [
  {
    asset: "editor-before.png / editor-edit.png / editor-saved.png",
    source: "scripts/lumo-next/capture.mjs",
    kind: "Current production FileWorkbench with isolated demonstration data and edit/save operations",
  },
  {
    asset: "extensions.png",
    source: "work/editor-extensions-native/extension-details-native.png",
    crop: [0, 0, 2165, 1125],
  },
  {
    asset: "workflow.png",
    source: "work/qa/plugin-redesign-implementation-20261211/workflow-editor-1280.jpg",
    crop: [0, 0, 1280, 696],
  },
  {
    asset: "workflow-library.png",
    source: "work/qa/plugin-redesign-implementation-20261211/workflow-management-1280.jpg",
    crop: [0, 0, 1280, 550],
  },
  { asset: "inbox.png", source: "work/qa/task-center/desktop-inbox-dark.png" },
  { asset: "mobile-inbox.png", source: "work/qa/task-center/mobile-inbox.png" },
];
for (const item of sources)
  item.sourceSha256 = createHash("sha256")
    .update(await fs.readFile(path.join(root, item.source)))
    .digest("hex");
await fs.writeFile(path.join(out, "asset-sources.json"), JSON.stringify(sources, null, 2));
const storyboard = `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{width:1800px;height:1280px;margin:0;padding:22px;background:#0b0d1a;color:#f5f5fc;font-family:"PingFang SC",sans-serif}h1{font-size:34px;margin:0 0 25px;font-weight:550}main{display:grid;grid-template-columns:repeat(3,1fr);gap:18px 16px}figure{margin:0}img{width:100%;display:block;border-radius:7px}figcaption{font-size:20px;padding:8px 3px;color:#c5c5db}</style><h1>Lumo · 能力进阶篇 / 50 秒分镜一览</h1><main>${timeline.map((s, i) => `<figure><img src="scene-${String(i + 1).padStart(2, "0")}.png"><figcaption>${stamp(s.start)} ${s.title}</figcaption></figure>`).join("")}</main>`;
await fs.writeFile(path.join(out, "storyboard.html"), storyboard);
await fs.writeFile(
  path.join(out, "index.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lumo · 能力进阶篇</title><style>*{box-sizing:border-box}body{margin:0;background:#0b0e1a;color:#f1f0f8;font-family:"PingFang SC",system-ui,sans-serif}main{max-width:1440px;margin:auto;padding:36px 40px 60px}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:22px}h1{font-size:30px;letter-spacing:-.5px;margin:0}header p{color:#a3a9be;margin:0;font-size:15px}video{width:100%;display:block;background:#03050c;border:1px solid #34354d;border-radius:15px}nav{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}button,a{font:inherit;color:inherit}button{cursor:pointer;border:1px solid #48435f;background:#191d30;padding:11px 18px;border-radius:12px}button:hover{background:#292740}button:focus-visible,a:focus-visible{outline:2px solid #b4a4ff;outline-offset:4px}.intro{font-size:20px;color:#c2c5d5;line-height:1.8;max-width:950px}footer{display:flex;gap:24px;flex-wrap:wrap;padding-top:22px}a{color:#c5b8ff;text-decoration:none}a:hover{text-decoration:underline}.meta{color:#8e96ad;font-size:14px;margin-top:28px}@media(max-width:700px){main{padding:22px 15px}header{display:block}header p{margin-top:12px}h1{font-size:25px}.intro{font-size:17px}}</style></head><body><main><header><h1>Lumo · 能力进阶篇</h1><p>50 秒 / 1080p / 中文旁白与字幕</p></header><video controls playsinline preload="metadata" poster="Lumo-能力进阶篇-封面.png" src="Lumo-能力进阶篇-50秒-1080p.mp4"></video><nav aria-label="视频章节"><button data-time="0">00:00 品牌开场</button><button data-time="4">00:04 编码与扩展</button><button data-time="15.4">00:15 规范化工作流</button><button data-time="28.7">00:28 任务收件箱</button><button data-time="46.1">00:46 探索 Lumo</button></nav><p class="intro">任务有入口，执行有流程，代码有落点。<br>作为品牌宣传片的能力补充，本片展示内置编码、VS Code 扩展、工作流编排与多来源任务接收，如何在同一个工作台持续推进工作。</p><footer><a href="Lumo-能力进阶篇-50秒-1080p.mp4" download>下载完整 MP4</a><a href="Lumo-能力进阶篇-分镜与旁白.md">分镜与旁白</a><a href="Lumo-能力进阶篇.srt" download>中文字幕 SRT</a><a href="motion-source.html">动画源预览</a><a href="Lumo-能力进阶篇-分镜一览.jpg">分镜一览</a></footer><p class="meta">1920 × 1080 · 30 fps · H.264 / AAC · 产品界面与演示动画 · 原创电子配乐</p></main><script>const video=document.querySelector('video');for(const button of document.querySelectorAll('button[data-time]'))button.onclick=()=>{video.currentTime=Number(button.dataset.time);video.play().catch(()=>{});};</script></body></html>`,
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1800, height: 1280 } });
  await page.goto(pathToFileURL(path.join(out, "storyboard.html")).href);
  await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
  await page.screenshot({
    path: path.join(out, "Lumo-能力进阶篇-分镜一览.jpg"),
    type: "jpeg",
    quality: 94,
  });
} finally {
  await browser.close();
}
console.log("Player, script, subtitles, cover, storyboard and asset sources ready.");
