import { isDeepStrictEqual, parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { cp, mkdir, readFile, copyFile, writeFile } from "node:fs/promises";
import { resolve, basename } from "node:path";
import {
  deploymentEnvironment,
  deploymentOrigin,
  deploymentHost,
  deploymentAdmin,
  deploymentAsset,
} from "./deployment-environment.mjs";
import { pluginPackages } from "./plugin-packages.mjs";
const root = resolve(import.meta.dirname, "..");
const { values } = parseArgs({
  options: { "defer-plugin-registration": { type: "boolean", default: false } },
});
const operator = deploymentEnvironment();
const host = deploymentHost(operator);
const admin = deploymentAdmin(operator);
const origin = deploymentOrigin(operator);
const release = operator.LUMO_RELEASE || new Date().toISOString().replace(/[-:.]/g, "");
if (!/^[A-Za-z0-9._-]+$/.test(release)) throw new Error("Invalid LUMO_RELEASE");
const sshArgs = operator.LUMO_SSH_CONTROL ? ["-S", operator.LUMO_SSH_CONTROL] : [];
const env = {
  ...operator,
  VITE_LUMO_API: origin,
  VITE_LUMO_ADMIN_URL: `${origin}/admin/`,
  EXPO_PUBLIC_LUMO_API: origin,
  CI: "1",
  EXPO_OFFLINE: "1",
};
const quote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'";
function run(command, args, options = {}) {
  return new Promise((done, reject) => {
    const { input, ...spawnOptions } = options;
    const windowsPnpm = process.platform === "win32" && command === "pnpm";
    const child = spawn(windowsPnpm ? "pnpm.cmd" : command, args, {
      cwd: root,
      env,
      stdio: input === undefined ? "inherit" : ["pipe", "inherit", "inherit"],
      shell: windowsPnpm,
      ...spawnOptions,
    });
    if (input !== undefined) {
      child.stdin.on("error", reject);
      child.stdin.end(input);
    }
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done() : reject(new Error(`${command} exited ${code}`)),
    );
  });
}
const officialPlugins = (await pluginPackages(root)).map((plugin) => plugin.package);
async function npmMetadata(plugin) {
  const url = `https://registry.npmjs.org/${encodeURIComponent(plugin.name)}/${plugin.version}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
      if (response.status >= 500) throw new Error(`npm HTTP ${response.status}`);
      return response;
    } catch (error) {
      if (attempt === 3)
        throw new Error(`无法验证 npm 发布 ${plugin.name}@${plugin.version}：${error.message}`, {
          cause: error,
        });
      console.warn(`npm 网络暂不可用，重试验证 ${plugin.name}@${plugin.version}（${attempt}/3）`);
    }
  }
}
for (const plugin of values["defer-plugin-registration"] ? [] : officialPlugins) {
  const npmRelease = await npmMetadata(plugin);
  if (!npmRelease.ok)
    throw new Error(
      `请先将 ${plugin.name}@${plugin.version} 公开发布到 npm，再执行部署（HTTP ${npmRelease.status}）`,
    );
  const npmMeta = await npmRelease.json();
  if (
    !isDeepStrictEqual(npmMeta.lumo, plugin.lumo) ||
    new URL(npmMeta.dist?.tarball).origin !== "https://registry.npmjs.org"
  )
    throw new Error("npm 已发布清单与本地插件不一致");
}
// Deployment credentials are for production bootstrap and verification only.
// Test instances must not inherit an administrator from the release shell.
// React/Vite tests need their test exports; production is only for the build
// and deployed runtime, even when deployment credentials are loaded beforehand.
const validationEnv = { ...env, NODE_ENV: "test" };
for (const key of [
  "LUMO_ADMIN_PASSWORD",
  "LUMO_ADMIN_EMAIL",
  "LUMO_SERVER_DB",
  "LUMO_SERVER_SECRET",
  "LUMO_WEB_ORIGINS",
  "LUMO_TRUSTED_PROXY_IPS",
  "LUMO_RELAY_REDIS_URL",
  "LUMO_SERVER_HOST",
  "PORT",
])
  delete validationEnv[key];
await run("pnpm", ["run", "check"], { env: validationEnv });
await run("pnpm", ["test"], { env: validationEnv });
const browserEnv = {
  ...env,
  VITE_LUMO_API: "same-origin",
  VITE_LUMO_ADMIN_URL: "/admin/",
  EXPO_PUBLIC_LUMO_API: "same-origin",
};
await run("pnpm", ["--filter", "@lumo/web", "run", "build"], { env: browserEnv });
await run("pnpm", ["--filter", "@lumo/admin", "run", "build", "--base=/admin/"], {
  env: browserEnv,
});
await run("pnpm", ["--filter", "@lumo/mobile", "run", "build"], { env: browserEnv });
const staging = resolve(root, "work", "deploy", release);
await mkdir(staging, { recursive: true });
for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".dockerignore"])
  await copyFile(resolve(root, file), resolve(staging, file));
for (const dir of [
  "deploy",
  "patches",
  "apps/server",
  "packages/protocol",
  "apps/web/dist",
  "apps/admin/dist",
  "apps/mobile/dist",
]) {
  await cp(resolve(root, dir), resolve(staging, dir), {
    recursive: true,
    filter: (source) =>
      deploymentAsset(source) &&
      source !== resolve(root, "apps/web/dist/downloads") &&
      (dir.endsWith("/dist") || !["node_modules", ".data"].includes(basename(source))),
  });
}
await writeFile(
  resolve(staging, "apps/server/scripts/official-package.json"),
  JSON.stringify(
    values["defer-plugin-registration"]
      ? []
      : officialPlugins.map((plugin) => ({ name: plugin.name, version: plugin.version })),
  ),
);
if (values["defer-plugin-registration"])
  console.log(
    "Official plugin registration deferred; existing published catalog will be retained.",
  );
await run("ssh", [
  ...sshArgs,
  host,
  `mkdir -p ${quote(`/opt/lumo/releases/${release}`)} /opt/lumo/shared/{data,downloads,acme,backups}; chown -R 1000:1000 /opt/lumo/shared/data; chmod 700 /opt/lumo/shared/data /opt/lumo/shared/backups; test -f /opt/lumo/shared/runtime.env`,
]);
const remoteEnvironment = {
  LUMO_PUBLIC_ORIGIN: origin,
  LUMO_DEPLOY_ADMIN: admin,
  LUMO_TLS_IP: operator.LUMO_TLS_IP || "",
  LUMO_TLS_DOMAIN: operator.LUMO_TLS_DOMAIN || "",
};
await run(
  "ssh",
  [
    ...sshArgs,
    host,
    'umask 077; temporary=$(mktemp /opt/lumo/shared/.deploy-env.XXXXXX) && cat > "$temporary" && mv -f "$temporary" /opt/lumo/shared/deploy.env',
  ],
  {
    input:
      Object.entries(remoteEnvironment)
        .map(([key, value]) => `${key}=${quote(value)}`)
        .join("\n") + "\n",
  },
);
await new Promise((done, reject) => {
  const tar = spawn("tar", ["-czf", "-", "."], {
    cwd: staging,
    env: { ...env, COPYFILE_DISABLE: "1" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ssh = spawn(
    "ssh",
    [...sshArgs, host, `tar xzf - -C ${quote(`/opt/lumo/releases/${release}`)}`],
    { env, stdio: ["pipe", "inherit", "inherit"] },
  );
  tar.stdout.pipe(ssh.stdin);
  const finish = (child) =>
    new Promise((res, rej) => {
      child.on("error", rej);
      child.on("exit", (code) => (code === 0 ? res() : rej(new Error(`Upload exited ${code}`))));
    });
  Promise.all([finish(tar), finish(ssh)]).then(done, reject);
});
await run("ssh", [
  ...sshArgs,
  host,
  `chmod +x /opt/lumo/releases/${release}/deploy/*.sh && LUMO_PUBLIC_ORIGIN=${quote(origin)} /opt/lumo/releases/${release}/deploy/activate.sh ${quote(release)}`,
]);
console.log(`Deployment ${release} activated. Public verification: ${origin}/health`);
