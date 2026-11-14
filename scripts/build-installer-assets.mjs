// Checked-in artwork is used by packaging; this design tool is not shipped in Lumo.
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
const root = fileURLToPath(new URL("../", import.meta.url));
const dir = resolve(root, "apps/desktop/src-tauri/installer");
const layout = JSON.parse(await readFile(resolve(dir, "layout.json"), "utf8"));
const chrome =
  process.env.LUMO_CHROME_PATH ||
  (process.platform === "darwin" &&
  existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : undefined);
const browser = await chromium.launch({
  headless: true,
  ...(chrome ? { executablePath: chrome } : {}),
});
function bmp(bytes) {
  const { width, height, data } = PNG.sync.read(bytes),
    stride = (width * 3 + 3) & ~3;
  const file = Buffer.alloc(54 + stride * height);
  file.write("BM");
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  file.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4,
        j = 54 + (height - y - 1) * stride + x * 3;
      file[j] = data[i + 2];
      file[j + 1] = data[i + 1];
      file[j + 2] = data[i];
    }
  return file;
}
try {
  for (const scale of [1, 2]) {
    const page = await browser.newPage({
      viewport: layout.content,
      deviceScaleFactor: scale,
    });
    await page.goto(pathToFileURL(resolve(dir, "design.html")).href);
    await page.evaluate(() =>
      Promise.all(
        [...document.images]
          .filter((image) => image.getAttribute("src"))
          .map((image) => image.decode()),
      ),
    );
    await page.screenshot({
      path: resolve(dir, `background${scale === 2 ? "@2x" : ""}.png`),
    });
    await page.close();
  }
  for (const [variant, width, height] of [
    ["nsis-side", 164, 314],
    ["nsis-header", 150, 57],
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(
      pathToFileURL(resolve(dir, "design.html")).href + "?variant=" + variant,
    );
    await page.evaluate(() =>
      Promise.all(
        [...document.images]
          .filter((image) => image.getAttribute("src"))
          .map((image) => image.decode()),
      ),
    );
    const bytes = await page.screenshot();
    await writeFile(resolve(dir, variant + ".bmp"), bmp(bytes));
    await page.close();
  }
  // Finder reads both 1× and 2× TIFF representations at the same logical size.
  if (process.platform === "darwin") {
    for (const scale of [1, 2])
      execFileSync(
        "sips",
        [
          "-s",
          "format",
          "tiff",
          resolve(dir, `background${scale === 2 ? "@2x" : ""}.png`),
          "--out",
          resolve(dir, `background${scale === 2 ? "@2x" : ""}.tiff`),
        ],
        { stdio: "ignore" },
      );
    execFileSync(
      "tiffutil",
      [
        "-cathidpicheck",
        resolve(dir, "background.tiff"),
        resolve(dir, "background@2x.tiff"),
        "-out",
        resolve(dir, "background-retina.tiff"),
      ],
      { stdio: "ignore" },
    );
    await Promise.all(
      ["background.tiff", "background@2x.tiff"].map((name) =>
        unlink(resolve(dir, name)),
      ),
    );
  }
  console.log(
    `Installer artwork generated: macOS ${layout.content.width}×${layout.content.height} @1×/@2× and Windows 24-bit BMP.`,
  );
} finally {
  await browser.close();
}
