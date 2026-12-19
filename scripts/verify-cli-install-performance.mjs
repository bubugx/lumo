import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const output = resolve(process.env.LUMO_CLI_PERF_OUTPUT || "work/deploy/cli-install-performance");
await mkdir(output, { recursive: true });
const command = [
  "test",
  "--locked",
  "--lib",
  "cli_install::node_runtime::tests::private_runtime_performance_stays_within_install_budgets",
  "--",
  "--nocapture",
];
const child = spawn("cargo", command, {
  cwd: resolve("apps/desktop/src-tauri"),
  env: { ...process.env, CARGO_TERM_COLOR: "never" },
});
let text = "";
child.stdout.on("data", (chunk) => {
  text += chunk;
  process.stdout.write(chunk);
});
child.stderr.on("data", (chunk) => {
  text += chunk;
  process.stderr.write(chunk);
});
const code = await new Promise((resolveCode) => child.on("close", resolveCode));
if (code !== 0) throw new Error(`CLI performance test failed with exit code ${code}`);
const match = text.match(/CLI_PERF\s+(\{[^\n]+\})/);
if (!match) throw new Error("CLI performance marker was not emitted");
const metrics = JSON.parse(match[1]);
const report = {
  passed: true,
  system: process.platform,
  architecture: process.arch,
  metrics,
  budgets: { launcherP95Ms: 500, extract1MiBP95Ms: 1500 },
  measurements: {
    launcher: "20 relocated private launcher processes with OS-only PATH",
    extraction: "5 safe 1 MiB official archive extractions",
  },
  limitations: [
    `This sample was measured on ${process.platform}/${process.arch}; results do not cover other platforms`,
    "It measures installation primitives and launcher startup, not network cold-download time",
  ],
  checkedAt: new Date().toISOString(),
};
await writeFile(resolve(output, "cli-install-performance.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
