import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const filter = process.argv[2];
if (!filter) throw new Error("Pass the native test filter");
const cargo = spawn("cargo", ["test", "--locked", "--lib", "--no-default-features", filter], {
  cwd: fileURLToPath(new URL("../apps/desktop/src-tauri", import.meta.url)),
  env: { ...process.env, CARGO_TERM_COLOR: "never" },
});
let tail = "";
for (const [stream, destination] of [
  [cargo.stdout, process.stdout],
  [cargo.stderr, process.stderr],
]) {
  stream.on("data", (chunk) => {
    destination.write(chunk);
    tail = (tail + chunk.toString()).slice(-8000);
  });
}
cargo.on("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});
cargo.on("close", (code) => {
  if (code !== 0) {
    // Keep the actual assertion or loader error visible in the check details,
    // even when the full GitHub job log is unavailable to the reviewer.
    const message = stripVTControlCharacters(tail)
      .slice(-1500)
      .replaceAll("%", "%25")
      .replaceAll("\r", "%0D")
      .replaceAll("\n", "%0A");
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=Native tests failed::${message}`);
    process.exitCode = code || 1;
  }
});
