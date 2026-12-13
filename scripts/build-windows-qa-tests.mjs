import { spawn } from "node:child_process";
import { access, copyFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join, dirname, delimiter } from "node:path";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

// Standalone Rust tests need the same Common Controls v6 manifest as the
// production Tauri executable. A sidecar manifest does not fix the loader.
const root = resolve(import.meta.dirname, "..");
// A config/resource change reruns tauri-winres even with cached Rust objects.
// Use the repository's configured resource compiler on non-Windows hosts.
if (process.platform !== "win32") {
  try {
    await access(join(root, ".tools/bin/llvm-rc"));
    process.env.PATH = join(root, ".tools/bin") + delimiter + process.env.PATH;
  } catch {}
}
const target = process.env.LUMO_QA_WINDOWS_TARGET || "x86_64-pc-windows-msvc";
if (!["x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc"].includes(target))
  throw Error("Unsupported Windows QA target");
const manifest = join(root, "apps/desktop/src-tauri/Cargo.toml");
const output = resolve(
  process.argv[2] || join(root, "work/qa-vms/windows-tests-with-resource.exe"),
);
const cargoPrefix = process.platform === "win32" ? [] : ["xwin"];
async function cargo(args) {
  const messages = [];
  await new Promise((done, reject) => {
    const child = spawn("cargo", [...cargoPrefix, ...args], {
      cwd: root,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          const value = JSON.parse(line);
          messages.push(value);
          if (value.message?.rendered) process.stderr.write(value.message.rendered);
        } catch {
          if (line) process.stdout.write(line + "\n");
        }
      }
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done() : reject(Error(`Windows QA build exited ${code}`)),
    );
  });
  return messages;
}
const common = ["--manifest-path", manifest, "--target", target, "--lib", "--message-format=json"];
const initial = await cargo(["test", ...common, "--no-run"]);
const resources = initial.filter(
  (m) =>
    m.reason === "build-script-executed" &&
    m.package_id?.startsWith("path+file:") &&
    /#lumo@/.test(m.package_id),
);
let resource;
for (const message of resources) {
  const candidate = join(message.out_dir, "resource.lib");
  try {
    await access(candidate);
    resource = candidate;
  } catch {}
}
if (!resource)
  throw Error(
    "Production Common Controls resource.lib was not emitted; refusing an unmanifested test executable",
  );
const linked = await cargo([
  "rustc",
  ...common,
  "--profile",
  "test",
  "--",
  "-C",
  `link-arg=${resource}`,
]);
const artifact = linked.findLast(
  (m) =>
    m.reason === "compiler-artifact" &&
    m.target?.name === "lumo_lib" &&
    m.profile?.test &&
    m.executable,
);
if (!artifact) throw Error("No linked Windows test executable returned by Cargo");
await mkdir(dirname(output), { recursive: true });
await copyFile(artifact.executable, output);
const digest = (path) =>
  readFile(path).then((bytes) => createHash("sha256").update(bytes).digest("hex"));
const report = {
  checkedAt: new Date().toISOString(),
  target,
  executable: output,
  sha256: await digest(output),
  productionResource: resource,
  productionResourceSha256: await digest(resource),
  nativeExecution: false,
};
await writeFile(output + ".json", JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
