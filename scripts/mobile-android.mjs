import { spawn, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, dirname, delimiter } from "node:path";

const root = resolve(import.meta.dirname, "..");
const mobile = resolve(root, "apps/mobile");
const env = { ...process.env, CI: "1" };
if (process.platform === "darwin") {
  env.LC_ALL = "en_US.UTF-8";
  env.LANG = "en_US.UTF-8";
}
const localJava = resolve(root, ".tools/jdk17/Contents/Home");
const localSdk = resolve(root, ".tools/android-sdk");
if (!env.JAVA_HOME) {
  if (existsSync(localJava)) env.JAVA_HOME = localJava;
  else
    try {
      env.JAVA_HOME = execFileSync("/usr/libexec/java_home", ["-v", "17"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {}
}
env.ANDROID_HOME ||= env.ANDROID_SDK_ROOT;
if (!env.ANDROID_HOME && existsSync(localSdk)) env.ANDROID_HOME = localSdk;
if (!env.JAVA_HOME || !existsSync(resolve(env.JAVA_HOME, "bin/java")))
  throw Error("需要 JDK 17；设置 JAVA_HOME，或安装到项目 .tools/jdk17/Contents/Home。");
if (!env.ANDROID_HOME || !existsSync(env.ANDROID_HOME))
  throw Error(
    "需要 Android SDK；设置 ANDROID_HOME，或安装到项目 .tools/android-sdk。详见 docs/mobile.md。",
  );
env.ANDROID_SDK_ROOT = env.ANDROID_HOME;
env.GRADLE_USER_HOME ||= resolve(root, ".tools/gradle");
env.NODE_BINARY = process.execPath;
env.PATH = [
  dirname(process.execPath),
  resolve(env.JAVA_HOME, "bin"),
  resolve(env.ANDROID_HOME, "platform-tools"),
  env.PATH,
]
  .filter(Boolean)
  .join(delimiter);
const run = (command, args, cwd) =>
  new Promise((done, fail) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: "inherit",
      shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(command),
    });
    child.on("error", fail);
    child.on("exit", (code, signal) =>
      code === 0 ? done() : fail(Error(`${command} 退出：${code ?? signal}`)),
    );
  });
await run(process.execPath, ["scripts/prepare-mermaid.mjs"], mobile);
await run(
  process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  ["exec", "expo", "prebuild", "--platform", "android", "--no-install"],
  mobile,
);
const architectures = process.env.LUMO_ANDROID_ARCHITECTURES || "arm64-v8a";
if (
  !/^(arm64-v8a|armeabi-v7a|x86|x86_64)(,(arm64-v8a|armeabi-v7a|x86|x86_64))*$/.test(architectures)
)
  throw Error("LUMO_ANDROID_ARCHITECTURES 不是支持的 Android ABI 列表。");
console.log("构建 Lumo Android 本机预览包（Expo 默认开发签名）。");
const localGradle = resolve(
  root,
  ".tools/gradle-dist/gradle-8.14.3/bin",
  process.platform === "win32" ? "gradle.bat" : "gradle",
);
await run(
  existsSync(localGradle)
    ? localGradle
    : process.platform === "win32"
      ? "gradlew.bat"
      : "./gradlew",
  [
    ...(env.LUMO_GRADLE_VERBOSE === "1" ? ["--info"] : []),
    ...(env.LUMO_GRADLE_MIRRORS === "1"
      ? ["--init-script", resolve(root, "scripts/gradle-mirrors.init.gradle")]
      : []),
    "--no-daemon",
    ...(env.LUMO_GRADLE_BUILD_CACHE === "1" ? ["--build-cache"] : []),
    "--console",
    "plain",
    ":app:assembleRelease",
    `-PreactNativeArchitectures=${architectures}`,
    "-Dorg.gradle.workers.max=4",
  ],
  resolve(mobile, "android"),
);
const artifact = resolve(mobile, "android/app/build/outputs/apk/release/app-release.apk");
const bytes = await readFile(artifact);
console.log(
  JSON.stringify(
    {
      artifact,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      architectures,
      signing: "development preview",
    },
    null,
    2,
  ),
);
