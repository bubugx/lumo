import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { parseEnv } from "node:util";
import { resolve, delimiter } from "node:path";
const root = resolve(import.meta.dirname, "..");
const desktop = resolve(root, "apps/desktop");
const env = { ...process.env };
const args = process.argv.slice(2);
if (!args.length) args.push("dev");
const production = ["build", "bundle"].includes(args[0]);
// Root .env configures development. Packaged apps default to the public service;
// staging builds can explicitly set VITE_LUMO_API in the invoking environment.
if (production && env.VITE_LUMO_API === undefined)
  env.VITE_LUMO_API = "https://lumo.org.cn";
const dotenv = resolve(root, ".env");
if (existsSync(dotenv))
  for (const [key, value] of Object.entries(
    parseEnv(readFileSync(dotenv, "utf8")),
  ))
    if (
      env[key] === undefined &&
      !(production && key === "LUMO_UPDATE_SERVICE")
    )
      env[key] = value;
env.LUMO_UPDATE_SERVICE =
  env.LUMO_UPDATE_SERVICE ||
  env.VITE_LUMO_API ||
  (production ? "https://lumo.org.cn" : "http://127.0.0.1:4545");
if (existsSync(resolve(root, ".tools/cargo/bin/cargo"))) {
  env.CARGO_HOME = resolve(root, ".tools/cargo");
  env.RUSTUP_HOME = resolve(root, ".tools/rustup");
  env.PATH = resolve(root, ".tools/cargo/bin") + delimiter + env.PATH;
}
function availablePort(port) {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => error ? reject(error) : resolvePort(address.port));
    });
  });
}

if (args[0] === "dev") {
  const configuredPort = env.LUMO_DESKTOP_DEV_PORT;
  if (configuredPort !== undefined) {
    const port = Number(configuredPort);
    if (!/^\d+$/.test(configuredPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("LUMO_DESKTOP_DEV_PORT must be between 1 and 65535");
    }
  } else {
    let port;
    try {
      port = await availablePort(1420);
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
      port = await availablePort(0);
      console.log(`[Lumo] Port 1420 is in use. Starting desktop development on port ${port}.`);
    }
    env.LUMO_DESKTOP_DEV_PORT = String(port);
  }
}
// Write Finder layout metadata directly. The native Tauri DMG script otherwise
// needs Apple Events, and CI skips its background and icon positioning entirely.
let makeDmg = false;
if (
  process.platform === "darwin" &&
  ["build", "bundle"].includes(args[0]) &&
  !args.includes("--no-bundle")
) {
  const index = args.findIndex(
    (arg) =>
      arg === "--bundles" || arg === "-b" || arg.startsWith("--bundles="),
  );
  const end =
    index < 0
      ? -1
      : args.findIndex((arg, i) => i > index && arg.startsWith("-"));
  const stop = end < 0 ? args.length : end;
  const bundles =
    index < 0
      ? JSON.parse(
          readFileSync(resolve(desktop, "src-tauri/tauri.conf.json"), "utf8"),
        ).bundle.targets
      : (args[index].includes("=")
          ? args[index].split("=")[1]
          : args.slice(index + 1, stop).join(",")
        ).split(",");
  makeDmg = Array.isArray(bundles) && bundles.includes("dmg");
  if (makeDmg) {
    const nativeBundles = [
      ...new Set(["app", ...bundles.filter((bundle) => bundle !== "dmg")]),
    ].join(",");
    if (index < 0) args.push("--bundles", nativeBundles);
    else args.splice(index, stop - index, "--bundles", nativeBundles);
  }
}
args.push(
  "--config",
  JSON.stringify({
    ...(args[0] === "dev"
      ? { build: { devUrl: `http://127.0.0.1:${Number(env.LUMO_DESKTOP_DEV_PORT)}` } }
      : {}),
    ...(process.platform === "darwin" && env.APPLE_SIGNING_IDENTITY
      ? { bundle: { macOS: { signingIdentity: env.APPLE_SIGNING_IDENTITY } } }
      : {}),
    plugins: {
      updater: {
        dangerousInsecureTransportProtocol:
          env.LUMO_UPDATE_SERVICE.startsWith("http://"),
        ...(env.LUMO_UPDATER_PUBLIC_KEY
          ? { pubkey: env.LUMO_UPDATER_PUBLIC_KEY }
          : {}),
      },
    },
  }),
);
const child = spawn(
  process.execPath,
  [
    resolve(root, "node_modules/@tauri-apps/cli/tauri.js"),
    ...(args.length ? args : ["dev"]),
  ],
  { cwd: desktop, env, stdio: "inherit" },
);
child.on("exit", (code) => {
  if (code !== 0 || !makeDmg) process.exit(code ?? 1);
  const targetIndex = args.findIndex(
    (arg) => arg === "--target" || arg === "-t",
  );
  const target =
    targetIndex < 0
      ? args.find((arg) => arg.startsWith("--target="))?.slice(9)
      : args[targetIndex + 1];
  const result = spawnSync(
    process.execPath,
    [
      resolve(root, "scripts/build-macos-installer.mjs"),
      ...(target ? [`--target=${target}`] : []),
      ...(args.includes("--debug") || args.includes("-d") ? ["--debug"] : []),
    ],
    { cwd: root, env, stdio: "inherit" },
  );
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
});
