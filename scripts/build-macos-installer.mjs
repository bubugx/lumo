// Package native Finder metadata directly, including on CI without Finder access.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
if (process.platform !== "darwin") throw new Error("macOS 安装镜像必须在 macOS 上构建");
function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
const python =
  process.env.LUMO_INSTALLER_PYTHON || resolve(root, ".tools/installer-python/bin/python3");
if (!existsSync(python)) {
  if (process.env.LUMO_INSTALLER_PYTHON)
    throw new Error("LUMO_INSTALLER_PYTHON 指向的 Python 不存在");
  console.log("准备安装包构建工具（仅开发环境，不会打包进 Lumo）…");
  run("python3", ["-m", "venv", resolve(root, ".tools/installer-python")]);
}
const probe = spawnSync(python, ["-c", "import ds_store,mac_alias"]);
if (probe.status !== 0)
  run(python, [
    "-m",
    "pip",
    "install",
    "--disable-pip-version-check",
    "-r",
    "scripts/installer-requirements.txt",
  ]);
const desktop = resolve(root, "apps/desktop/src-tauri");
// Prefer the target requested by Tauri (including Intel/universal cross builds).
const target = process.argv.find((arg) => arg.startsWith("--target="))?.slice(9);
const targetDirectory = process.env.CARGO_TARGET_DIR
  ? resolve(root, process.env.CARGO_TARGET_DIR)
  : resolve(desktop, "target");
const profile = process.argv.includes("--debug") ? "debug" : "release";
const release = target
  ? resolve(targetDirectory, target, profile)
  : resolve(targetDirectory, profile);
const arch = target?.startsWith("x86_64")
  ? "x64"
  : target?.startsWith("universal")
    ? "universal"
    : process.arch;
const versionResult = spawnSync(
  "plutil",
  [
    "-extract",
    "CFBundleShortVersionString",
    "raw",
    "-o",
    "-",
    resolve(release, "bundle/macos/Lumo.app/Contents/Info.plist"),
  ],
  { encoding: "utf8" },
);
if (versionResult.status !== 0) throw new Error("找不到应用版本，请先构建 Lumo.app");
const version = versionResult.stdout.trim();
run(python, [
  "scripts/build-macos-installer.py",
  "--app",
  resolve(release, "bundle/macos/Lumo.app"),
  "--output",
  resolve(release, `bundle/dmg/Lumo_${version}_${arch}.dmg`),
  ...(profile === "debug" ? ["--development"] : []),
]);
