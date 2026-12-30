import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, createServer as createVite } from "vite";

const temp = await mkdtemp(join(process.env.LUMO_QA_TEMP_ROOT || tmpdir(), "lumo-permission-qa-"));
const project = join(temp, "project");
await mkdir(project);
execFileSync("git", ["init"], { cwd: project, stdio: "ignore" });
let finish,
  releaseWebhook,
  webhookCount = 0;
const result = new Promise((resolve) => {
  finish = resolve;
});
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/webhook") {
    req.resume();
    webhookCount++;
    releaseWebhook = () => res.end("accepted");
    return;
  }
  if (req.url === "/webhook-count") {
    res.end(String(webhookCount));
    return;
  }
  if (req.url === "/release-webhook") {
    releaseWebhook?.();
    res.end("ok");
    return;
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  res.end("ok");
  if (req.url === "/result") finish(JSON.parse(body));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const config = {
  endpoint: `http://127.0.0.1:${server.address().port}`,
  project,
  agent: {
    id: "cursor",
    name: "Cursor",
    protocol: "acp",
    command: process.execPath,
    args: [resolve("apps/desktop/tests/fixtures/permission-recovery-peer.mjs")],
    env: {},
    color: "#777",
    description: "Isolated ACP fixture",
  },
};
const plugins = [
  {
    name: "permission-recovery-qa",
    enforce: "pre",
    transform(_, id) {
      if (id === resolve("apps/desktop/src/main.tsx"))
        return `globalThis.__permissionRecoveryQA = ${JSON.stringify(config)}; void import(${JSON.stringify(resolve("scripts/fixtures/permission-recovery-main.tsx"))});`;
    },
  },
];
const frontend = {
  root: resolve("apps/desktop"),
  configFile: resolve("apps/desktop/vite.config.ts"),
  plugins,
};
let native, vite, timer;
try {
  // A precompiled isolated development binary may be reused on its configured dev URL.
  let binary = process.env.LUMO_PERMISSION_QA_BINARY;
  if (binary) {
    vite = await createVite({
      ...frontend,
      server: {
        host: "127.0.0.1",
        port: Number(process.env.LUMO_PERMISSION_QA_PORT || 41420),
        strictPort: true,
        hmr: false,
        watch: null,
      },
    });
    await vite.listen();
  } else {
    const output = join(temp, "dist");
    await build({
      ...frontend,
      build: { outDir: output, emptyOutDir: true, reportCompressedSize: false },
    });
    const tauriConfig = join(temp, "tauri.qa.json");
    await writeFile(
      tauriConfig,
      JSON.stringify({
        identifier: `studio.lumo.qa.permission-${Date.now()}`,
        build: { beforeBuildCommand: "", frontendDist: output },
        bundle: { active: false, createUpdaterArtifacts: false },
        app: {
          windows: [{ label: "main", title: "权限与保存恢复验收", width: 1440, height: 900 }],
        },
      }),
    );
    await new Promise((resolveBuild, reject) => {
      const child = spawn(
        process.execPath,
        [
          resolve("node_modules/@tauri-apps/cli/tauri.js"),
          "build",
          "--debug",
          "--no-bundle",
          "--config",
          tauriConfig,
        ],
        {
          cwd: resolve("apps/desktop"),
          stdio: "inherit",
          env: { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CARGO_INCREMENTAL: "0" },
        },
      );
      child.on("error", reject);
      child.on("exit", (code) =>
        code === 0 ? resolveBuild() : reject(Error(`Native build failed: ${code}`)),
      );
    });
    binary = resolve(
      "apps/desktop/src-tauri/target/debug",
      process.platform === "win32" ? "lumo.exe" : "lumo",
    );
  }
  native = spawn(resolve(binary), [], {
    stdio: "inherit",
    env: {
      ...process.env,
      LUMO_HOST_DATA_ROOT: join(temp, "data"),
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
  });
  native.on("error", (error) => finish({ passed: false, error: String(error) }));
  const report = await Promise.race([
    result,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Native permission recovery QA timeout")), 120000);
    }),
  ]);
  const output = { ...report, webhookCount, checkedAt: new Date().toISOString() };
  if (process.env.LUMO_PERMISSION_QA_RESULT)
    await writeFile(process.env.LUMO_PERMISSION_QA_RESULT, JSON.stringify(output, null, 2));
  console.log(output);
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(webhookCount, 1);
} finally {
  clearTimeout(timer);
  native?.kill();
  releaseWebhook?.();
  server.close();
  await vite?.close();
  await rm(temp, { recursive: true, force: true });
}
