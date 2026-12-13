// Verify the composed native window screenshot, not DOM hit testing alone.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PNG } from "pngjs";
const args = process.argv.slice(2),
  get = (name) => {
    const index = args.indexOf("--" + name);
    return index < 0 ? undefined : args[index + 1];
  };
if (!args.includes("--image") || !args.includes("--toast") || !args.includes("--control"))
  throw Error(
    "Usage: node scripts/assert-native-toast-pixels.mjs --image actual-native-window.png --toast x,y,width,height --control x,y,width,height [--scale 2] [--output report.json]. Rectangles use main DOM CSS coordinates, screenshot must be the same complete native window.",
  );
const picture = PNG.sync.read(await readFile(get("image"))),
  scale = Number(get("scale")) || 1;
const box = (name) => {
  const numbers = get(name).split(",").map(Number);
  assert(numbers.length === 4 && numbers.every(Number.isFinite), "Invalid rectangle");
  return numbers.map((value) => Math.round(value * scale));
};
const countMagenta = ([left, top, width, height], inset = 0) => {
  assert(
    width > inset * 2 &&
      height > inset * 2 &&
      left >= 0 &&
      top >= 0 &&
      left + width <= picture.width &&
      top + height <= picture.height,
    "Rectangle outside screenshot",
  );
  let matches = 0,
    samples = 0;
  for (let y = top + inset; y < top + height - inset; y++)
    for (let x = left + inset; x < left + width - inset; x++) {
      const i = (y * picture.width + x) * 4;
      if (
        picture.data[i] > 125 &&
        picture.data[i + 1] < 65 &&
        picture.data[i + 2] > 65 &&
        picture.data[i + 2] < 170
      )
        matches++;
      samples++;
    }
  return { matches, samples, fraction: matches / samples };
};
const toast = countMagenta(box("toast"), Math.max(3, Math.round(4 * scale))),
  control = countMagenta(box("control"));
const report = {
  passed: control.fraction > 0.65 && toast.fraction < 0.01,
  toast,
  control,
  scale,
  method:
    "The ordinary test plugin paints #b00070 behind the toast. A visible control patch proves that native content (or its retained real snapshot) was captured. Magenta inside the notification interior indicates native pixels obscuring the notification.",
  limits:
    "Use a same-window native screenshot and observed DOM coordinates; this detects overlap with the supplied high-contrast plugin, not text correctness or arbitrary plugins.",
};
const output = resolve(
  get("output") || "work/deploy/native-browser-acceptance/native-toast-pixels.json",
);
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, output }));
assert(
  report.passed,
  control.fraction <= 0.65
    ? "Inconclusive screenshot: control patch does not show the expected plugin pixels"
    : "Native plugin pixels overlap the notification interior",
);
