// Stage verified, real client artifacts for Vite dev or static production hosting.
import { parseArgs } from "node:util";
import { readFile, writeFile, mkdir, copyFile, rename, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve, extname } from "node:path";
import { platforms } from "../apps/web/src/platform.ts";
import { installerExtensions } from "./lib/release-platforms.mjs";

const { values } = parseArgs({
  options: {
    file: { type: "string" },
    platform: { type: "string" },
    version: { type: "string" },
    preview: { type: "boolean", default: false },
  },
});
if (
  !values.file ||
  !values.platform ||
  !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(values.version || "")
) {
  throw new Error(
    "用法：pnpm run web:release --file <安装包> --platform mac-arm64 --version 0.1.0 --preview",
  );
}
const linuxFormats = Object.entries(installerExtensions)
  .filter(([platform]) => platform.startsWith("linux-"))
  .map(([, formats]) => formats)
  .find((formats) => Object.hasOwn(formats, values.platform));
if (
  !linuxFormats &&
  !platforms.some(
    (item) =>
      item.id !== "linux" && item.variants.some((variant) => variant.id === values.platform),
  )
)
  throw new Error("不支持的平台标识");
const suffix = values.file.toLowerCase();
const extension = suffix.endsWith(".tar.gz") ? ".tar.gz" : extname(suffix);
if (
  linuxFormats
    ? linuxFormats[values.platform] !== extension
    : ![".zip", ".dmg", ".exe", ".msi", ".deb", ".appimage", ".apk", ".ipa"].includes(extension)
)
  throw new Error("请提供客户端安装包");
const source = resolve(values.file);
const bytes = (await stat(source)).size;
if (!bytes) throw new Error("安装包为空");
const hash = createHash("sha256");
for await (const chunk of createReadStream(source)) hash.update(chunk);
const sha256 = hash.digest("hex");
const dir = process.env.LUMO_CLIENT_OUTPUT
  ? resolve(process.env.LUMO_CLIENT_OUTPUT)
  : fileURLToPath(new URL("../apps/web/public/downloads/", import.meta.url));
await mkdir(dir, { recursive: true });
let artifacts = [];
try {
  artifacts = JSON.parse(await readFile(resolve(dir, "latest.json"), "utf8")).artifacts || [];
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const arch = { "linux-x64-appimage": "x86_64", "linux-arm64-appimage": "aarch64" }[values.platform];
const filename = `Lumo-${values.version}-${arch ?? values.platform}-${sha256.slice(0, 12)}${arch ? ".AppImage" : extension}`;
await copyFile(source, resolve(dir, `${filename}.part`));
await rename(resolve(dir, `${filename}.part`), resolve(dir, filename));
const entry = {
  platform: values.platform,
  version: values.version,
  preview: values.preview,
  bytes,
  sha256,
  url: `/downloads/${filename}`,
};
artifacts = [...artifacts.filter((item) => item.platform !== values.platform), entry];
await writeFile(resolve(dir, "latest.json.part"), JSON.stringify({ artifacts }, null, 2) + "\n");
await rename(resolve(dir, "latest.json.part"), resolve(dir, "latest.json"));
console.log(JSON.stringify(entry, null, 2));
