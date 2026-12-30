// Runs in the existing trusted server image, with only incoming/downloads mounted.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, lstat, rename, copyFile, chmod, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
const source = resolve(process.argv[2] || "/incoming"),
  target = resolve(process.argv[3] || "/downloads");
const read = async (name) => JSON.parse(await readFile(join(source, name), "utf8"));
const digest = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};
const manifestName = process.argv[4] || "latest.json";
if (!["latest.json", "preview.json"].includes(manifestName))
  throw Error("Invalid download channel");
const preview = manifestName === "preview.json";
const incoming = (await read("latest.json")).artifacts;
async function currentManifest(name) {
  try {
    return JSON.parse(await readFile(join(target, name), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
const atomic = async (name, value) => {
  const path = join(target, name + ".part");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o644 });
  await chmod(path, 0o644);
  await rename(path, join(target, name));
};

let updates;
try {
  updates = await read("updates.json");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (!Array.isArray(incoming) || !incoming.length) throw Error("Empty download manifest");
const stableVersion = /^\d+\.\d+\.\d+$/;
const betaVersion = /^\d+\.\d+\.\d+-beta$/;
if (
  incoming.some(
    ({ version, platform }) =>
      !(preview && platform !== "android" ? betaVersion : stableVersion).test(version),
  )
)
  throw Error("Download version does not match its channel");
if (preview && updates)
  throw Error("Beta signed updates must be registered separately from installers");
const compare = (left, right) => {
  if (preview) {
    left = left.replace(/-beta$/, "");
    right = right.replace(/-beta$/, "");
  }
  if (![left, right].every((version) => stableVersion.test(version)))
    throw Error("Invalid download version");
  const a = left.split(".").map(Number),
    b = right.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
};
const previousManifest = await currentManifest(manifestName);
const old = previousManifest?.artifacts ?? [];
for (const item of incoming) {
  const current = old.find((a) => a.platform === item.platform);
  if (current && compare(item.version, current.version) < 0)
    throw Error(`Cannot replace a newer download: ${item.platform}`);
  if (
    current &&
    item.platform !== "android" &&
    current.version === item.version &&
    current.sha256 &&
    item.sha256 !== current.sha256
  )
    throw Error("Immutable desktop download conflict");
}
if (updates) {
  const previous = await currentManifest("updates.json");
  if (previous && compare(updates.version, previous.version) < 0)
    throw Error("Cannot replace a newer signed update manifest");
  if (previous?.version === updates.version) {
    const { isDeepStrictEqual } = await import("node:util");
    if (!isDeepStrictEqual(previous, updates)) throw Error("Immutable signed update conflict");
  }
}
if (preview) {
  const betaArtifacts =
    /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/(v\d+\.\d+\.\d+-beta)\/([A-Za-z0-9][A-Za-z0-9._-]*)$/;
  const version = incoming.find((item) => item.platform !== "android")?.version;
  if (
    !version ||
    incoming.some((item) => {
      const match = betaArtifacts.exec(item.downloadUrl);
      return (
        item.preview !== true ||
        match?.[1] !== `v${version}` ||
        item.url !== `/downloads/${match?.[2]}` ||
        (item.platform !== "android" && item.version !== version)
      );
    })
  )
    throw Error("Invalid beta download manifest");
  const stable = (await currentManifest("latest.json"))?.artifacts ?? [];
  if (stable.some((item) => item.platform !== "android" && compare(item.version, version) >= 0))
    throw Error("A stable download already covers this beta version");
  await atomic(manifestName, { artifacts: incoming });
  await rm(join(source, "latest.json"));
  console.log(`Published ${incoming.length} preview installers`);
  process.exit(0);
}
const external =
  /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/v\d+\.\d+\.\d+\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
let redirects = {};
try {
  redirects = JSON.parse(await readFile(join(target, "github-redirects.json"), "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
for (const item of [...incoming, ...(updates?.artifacts || [])]) {
  const url = item.downloadUrl ?? item.url;
  if (external.test(url)) {
    if (item.downloadUrl) {
      if (
        !/^\/downloads\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(item.url) ||
        !url.endsWith("/" + item.url.split("/").pop())
      )
        throw Error("Invalid GitHub download alias");
      if (redirects[item.url] && redirects[item.url] !== url)
        throw Error("Immutable download conflict");
      redirects[item.url] = url;
    }
    continue;
  }
  if (item.downloadUrl || !/^\/downloads\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(item.url))
    throw Error("Invalid artifact URL");
  const file = join(source, item.url.slice("/downloads/".length)),
    stat = await lstat(file);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size !== item.bytes ||
    (await digest(file)) !== item.sha256
  )
    throw Error("Artifact size/checksum mismatch");
}
for (const filename of await readdir(source)) {
  if (["latest.json", "updates.json"].includes(filename) || !/^[A-Za-z0-9.-]+$/.test(filename))
    continue;
  const file = join(source, filename),
    destination = join(target, filename),
    stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error("Unexpected artifact");
  try {
    const existing = await lstat(destination);
    if (
      !existing.isFile() ||
      existing.isSymbolicLink() ||
      (await digest(destination)) !== (await digest(file))
    )
      throw Error("Immutable download conflict");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const pending = destination + ".part";
    await copyFile(file, pending);
    await chmod(pending, 0o644);
    await rename(pending, destination);
  }
}
if (Object.keys(redirects).length) await atomic("github-redirects.json", redirects);
if (updates) await atomic("updates.json", updates);
const platforms = new Set(incoming.map((item) => item.platform)),
  merged = [
    ...old.filter((item) => !platforms.has(item.platform)),
    ...incoming.map((item) =>
      item.platform === "android" && !item.downloadUrl && updates
        ? { ...item, releaseVersion: updates.version }
        : item,
    ),
  ];
const artifactKey = (item) =>
  JSON.stringify([item.platform, item.downloadUrl ?? item.url, item.releaseVersion]);
const activeKeys = new Set(merged.map(artifactKey));
const history = new Map();
for (const item of [...(previousManifest?.history ?? []), ...old]) {
  const key = artifactKey(item);
  if (!activeKeys.has(key)) history.set(key, item);
}
await atomic("latest.json", {
  artifacts: merged,
  ...(history.size && { history: [...history.values()] }),
});
if (updates) {
  const preview = (await currentManifest("preview.json"))?.artifacts ?? [];
  const desktop = preview.filter((item) => item.platform !== "android");
  if (
    desktop.length &&
    desktop.every(
      (item) =>
        item.version === `${updates.version}-beta` &&
        merged.some(
          (stable) => stable.platform === item.platform && stable.version === updates.version,
        ),
    )
  ) {
    await atomic("preview.json", { artifacts: [] });
    console.log(`Retired website downloads for v${updates.version}-beta`);
  }
}
console.log(
  JSON.stringify({
    published: merged.map(({ platform, url, bytes }) => ({ platform, url, bytes })),
  }),
);
for (const name of await readdir(source))
  await rm(join(source, name), { recursive: true, force: true });
