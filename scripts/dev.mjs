import { spawn } from "node:child_process";
const jobs = [
  ["server", "dev"],
  ["web", "dev"],
  ["admin", "dev"],
  ["mobile", "web"],
];
const children = jobs.map(([app, script]) =>
  spawn(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["--filter", `@lumo/${app}`, "run", script],
    { stdio: "inherit", env: process.env, shell: process.platform === "win32" },
  ),
);
function close() {
  for (const child of children) child.kill("SIGTERM");
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    close();
    process.exit(0);
  });
for (const child of children)
  child.on("exit", (code) => {
    if (code) {
      close();
      process.exitCode = code;
    }
  });
for (const child of children)
  child.on("error", (error) => {
    console.error(error.message);
    close();
    process.exitCode = 1;
  });
