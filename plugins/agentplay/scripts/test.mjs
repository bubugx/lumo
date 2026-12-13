import { spawnSync } from "node:child_process";
const result = spawnSync(
  process.execPath,
  [
    "--experimental-strip-types",
    "--test",
    new URL("../tests/engine.test.ts", import.meta.url).pathname,
  ],
  { stdio: "inherit" },
);
process.exitCode = result.status ?? 1;
