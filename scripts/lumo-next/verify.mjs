import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(root, "exports/lumo-next");
const video = path.join(out, "Lumo-能力进阶篇-50秒-1080p.mp4");
const exec = promisify(execFile);
const ffmpeg = process.env.LUMO_FFMPEG || "ffmpeg";
// Decode the complete deliverable, including audio, rather than only checking its header.
await exec(ffmpeg, ["-v", "error", "-i", video, "-f", "null", "-"], { maxBuffer: 4 * 1024 * 1024 });
const { stderr } = await exec(
  ffmpeg,
  ["-hide_banner", "-i", video, "-af", "volumedetect", "-vn", "-f", "null", "-"],
  { maxBuffer: 4 * 1024 * 1024 },
);
assert(stderr.includes("1920x1080") && stderr.includes("30 fps"));
assert(stderr.includes("aac") && stderr.includes("48000 Hz"));
const peak = Number(stderr.match(/max_volume: (-?[\d.]+) dB/)?.[1]);
assert(Number.isFinite(peak) && peak < 0, `unexpected audio peak ${peak}`);
const cues = JSON.parse(await fs.readFile(path.join(out, "captions.json"), "utf8"));
assert(cues.length > 20 && cues.every((c) => c.start >= 0 && c.end <= 50 && c.end > c.start));
assert(cues.every((c, i) => !i || c.start >= cues[i - 1].end));

const browser = await chromium.launch({ channel: "chrome", headless: true });
const errors = [];
let playback;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1120 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:16403/");
  await page.locator("video").evaluate(async (v) => {
    if (v.readyState < 1)
      await new Promise((resolve, reject) => {
        v.addEventListener("loadedmetadata", resolve, { once: true });
        v.addEventListener("error", () => reject(Error(v.error?.message)), { once: true });
      });
  });
  playback = await page.locator("video").evaluate(async (v) => {
    const samples = [];
    for (const time of [1, 7, 13, 19, 25, 31, 39, 44, 48.5]) {
      const seeked = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("seek timed out")), 5000);
        v.addEventListener(
          "seeked",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      v.currentTime = time;
      await seeked;
      samples.push({ requested: time, actual: v.currentTime, ready: v.readyState });
    }
    v.currentTime = 1;
    v.muted = true;
    await v.play();
    await new Promise((resolve) => setTimeout(resolve, 800));
    v.pause();
    return {
      duration: v.duration,
      width: v.videoWidth,
      height: v.videoHeight,
      playedUntil: v.currentTime,
      samples,
      error: v.error,
    };
  });
  assert(Math.abs(playback.duration - 50) < 0.05);
  assert.equal(playback.width, 1920);
  assert.equal(playback.height, 1080);
  assert(playback.playedUntil > 1.5 && !playback.error);
  await page.getByRole("button", { name: "00:28 任务收件箱" }).click();
  await page.locator("video").evaluate((v) => v.pause());
  const selectedTime = await page.locator("video").evaluate((v) => v.currentTime);
  assert(selectedTime >= 28.7 && selectedTime < 30);
  await page.screenshot({ path: path.join(out, "work/player-verified.png") });
  assert.equal(errors.length, 0, errors.join("\n"));
} finally {
  await browser.close();
}
const result = {
  fullDecode: "passed",
  bytes: (await fs.stat(video)).size,
  audio: { codec: "AAC", sampleRate: 48000, peakDbfs: peak },
  captions: { count: cues.length, orderedAndWithinDuration: true },
  playback,
  browserErrors: errors,
};
await fs.writeFile(path.join(out, "validation.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
