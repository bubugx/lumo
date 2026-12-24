import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const result = spawnSync(
  process.execPath,
  [
    "--experimental-strip-types",
    "--test",
    fileURLToPath(new URL("../tests/engine.test.ts", import.meta.url)),
  ],
  { stdio: "inherit" },
);
process.exitCode = result.status ?? 1;
