import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import assert from "node:assert/strict";

// The Swift host drives AppKit and WKWebView using the production Rust positioning body.
const output = resolve(
  process.env.LUMO_TITLEBAR_QA_OUTPUT ||
    ".lumo/sessions/af9b3c4a-e0a6-4e43-af86-de71e03e2c4e/artifacts/e17a8a31-28ce-453e-8e0b-8c7466f985bb",
);
const scratch =
  "/var/folders/q9/r2x69szj1hdd0rq2yzy4g1h40000gn/T/lumo/59386/af9b3c4a-e0a6-4e43-af86-de71e03e2c4e/titlebar-native";
await mkdir(output, { recursive: true });
await mkdir(scratch, { recursive: true });
const config = JSON.parse(await readFile("apps/desktop/src-tauri/tauri.conf.json", "utf8"));
assert(
  !config.app.windows[0].trafficLightPosition,
  "Tauri redraw must not override application positioning",
);
const source = await readFile("apps/desktop/src-tauri/src/macos.rs", "utf8");
const start = source.indexOf(
  "        if native.styleMask().contains(NSWindowStyleMask::FullScreen)",
  source.indexOf("pub fn align_titlebar"),
);
const end = source.indexOf("\n    });", start);
assert(start > 0 && end > start);
const rust = join(scratch, "alignment.rs");
await writeFile(
  rust,
  `use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};\n#[no_mangle]\npub unsafe extern "C" fn align_native(pointer: *const std::ffi::c_void) {\nlet native = &*(pointer as *const NSWindow);\n${source.slice(start, end)}\n}\n`,
);
const deps = resolve("apps/desktop/src-tauri/target/debug/deps");
const libraries = await Promise.all(
  (await readdir(deps))
    .filter((name) => /^libobjc2_app_kit-.*\.rlib$/.test(name))
    .map(async (name) => ({ name, time: (await stat(join(deps, name))).mtimeMs })),
);
libraries.sort((a, b) => b.time - a.time);
assert(libraries[0]);
const library = join(scratch, "libalignment.dylib");
execFileSync(
  "rustc",
  [
    "--edition=2021",
    "--crate-type=cdylib",
    "-L",
    "dependency=" + deps,
    "--extern",
    "objc2_app_kit=" + join(deps, libraries[0].name),
    rust,
    "-o",
    library,
  ],
  { stdio: "inherit" },
);
const executable = join(scratch, "verify-native-window");
execFileSync("swiftc", ["scripts/lib/verify-titlebar-native.swift", "-o", executable], {
  stdio: "inherit",
});
await new Promise((resolve, reject) => {
  const child = spawn(
    executable,
    [process.env.LUMO_SESSION_QA_URL || "http://127.0.0.1:1487", library, output],
    { stdio: "inherit" },
  );
  child.on("exit", (code) =>
    code === 0 ? resolve() : reject(Error("Native harness exited " + code)),
  );
});
const result = JSON.parse(await readFile(join(output, "native-window-verification.json"), "utf8"));
console.log(
  JSON.stringify(
    {
      passed: result.passed,
      samples: result.nativeSamples.length,
      maxCenterDeviation: result.maxCenterDeviation,
      webView: result.webView,
      error: result.error,
    },
    null,
    2,
  ),
);
assert(result.passed, result.error || "Native button center changed after resizing");
