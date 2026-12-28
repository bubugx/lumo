import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  deploymentEnvironment,
  deploymentHost,
  deploymentSshArgs,
} from "./deployment-environment.mjs";
const { values } = parseArgs({ options: { preview: { type: "boolean" } } });
const manifestName = values.preview ? "preview.json" : "latest.json";
const environment = deploymentEnvironment();
const host = deploymentHost(environment);
const root = resolve(import.meta.dirname, "..");
const directory = resolve(root, environment.LUMO_CLIENT_OUTPUT || "apps/web/public/downloads");
const manifest = JSON.parse(await readFile(resolve(directory, "latest.json"), "utf8"));
if (!manifest.artifacts?.length) throw new Error("没有已构建的安装包，不能发布下载清单");
let updates;
try {
  updates = JSON.parse(await readFile(resolve(directory, "updates.json"), "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (values.preview) updates = undefined;
const uploads = [...manifest.artifacts, ...(updates?.artifacts || [])];
const artifactFiles = uploads
  .filter((item) => !item.downloadUrl && !item.url.startsWith("https://github.com/"))
  .map((item) => {
    if (!/^\/downloads\/[A-Za-z0-9.-]+$/.test(item.url)) throw new Error("安装包路径无效");
    return item.url.slice("/downloads/".length);
  });
if ((values.preview || environment.LUMO_DOWNLOAD_METADATA_ONLY === "1") && artifactFiles.length)
  throw new Error("GitHub registration accepts metadata only");
const sshArgs = deploymentSshArgs(environment);
const incoming = `/opt/lumo/shared/incoming/${randomUUID()}`;
async function ssh(command, input) {
  return new Promise((done, reject) => {
    const child = spawn("ssh", [...sshArgs, host, command], {
      env: environment,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (input) child.stdin.end(input);
    else child.stdin.end();
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? done() : reject(new Error(`ssh exited ${code}`))));
  });
}
await ssh(`mkdir -p '${incoming}' /opt/lumo/shared/downloads`);
await new Promise((done, reject) => {
  const tar = spawn(
    "tar",
    ["-czf", "-", "latest.json", ...(updates ? ["updates.json"] : []), ...new Set(artifactFiles)],
    {
      cwd: directory,
      env: { ...environment, COPYFILE_DISABLE: "1" },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const remote = spawn("ssh", [...sshArgs, host, `tar xzf - -C '${incoming}'`], {
    env: environment,
    stdio: ["pipe", "inherit", "inherit"],
  });
  tar.stdout.pipe(remote.stdin);
  const exit = (child) =>
    new Promise((res, rej) => {
      child.on("error", rej);
      child.on("exit", (code) => (code === 0 ? res() : rej(new Error(`upload exited ${code}`))));
    });
  Promise.all([exit(tar), exit(remote)]).then(done, reject);
});
// Serialize publications on the host; execute JavaScript in the running API's trusted image.
const publisher = await readFile(resolve(root, "scripts/publish-downloads-remote.mjs"), "utf8");
await ssh(
  `image=$(docker inspect --format '{{.Config.Image}}' lumo-api-1) && flock -x /opt/lumo/shared/downloads/.publish.lock docker run --rm -i --network none --user 0:0 --cap-drop ALL --security-opt no-new-privileges -v '${incoming}:/incoming' -v /opt/lumo/shared/downloads:/downloads --entrypoint node "$image" --input-type=module - /incoming /downloads ${manifestName} && rmdir '${incoming}'`,
  publisher,
);
