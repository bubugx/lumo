import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile, copyFile, mkdir, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { githubDownloadURL, clientDownloadURL } from "../packages/protocol/client-download.ts";
import { verifyUpdateSignature } from "./update-signature.mjs";
import { validateClientRelease } from "../apps/server/src/client-updates.ts";
import { validateReleaseSource } from "./release-source.mjs";
import {
  installerExtensions,
  legacyLinuxInstallerExtensions,
  previousLinuxInstallerExtensions,
  platforms,
  validReleasePlatformSet,
} from "./lib/release-platforms.mjs";
import { serviceOrigin } from "./deployment-environment.mjs";
import { releaseBase } from "./lib/release-location.mjs";
import { isBetaRelease } from "./lib/release-version.mjs";

export { platforms, releaseBase };

export function checkAsset(item, base, url) {
  const attachment = githubDownloadURL(url);
  if (
    !attachment ||
    !attachment.startsWith(base) ||
    !/^[a-f0-9]{64}$/.test(item.sha256) ||
    !Number.isSafeInteger(item.bytes) ||
    item.bytes <= 0 ||
    item.bytes > 512 * 1024 * 1024
  )
    throw Error("Invalid GitHub release attachment metadata");
  return attachment;
}

export async function verifyBytes(item, stream) {
  const hash = createHash("sha256");
  let count = 0;
  for await (const chunk of stream) {
    count += chunk.length;
    if (count > item.bytes) throw Error("Release asset exceeds declared size");
    hash.update(chunk);
  }
  if (count !== item.bytes || hash.digest("hex") !== item.sha256)
    throw Error("Release asset size or SHA-256 mismatch");
}

export function validateManifests(latest, updates, base, tag, { allowLegacy = false } = {}) {
  const artifacts = latest.artifacts;
  if (!Array.isArray(artifacts)) throw Error("Missing release installers");
  let formats = installerExtensions;
  if (allowLegacy) {
    if (artifacts.some((item) => /^linux-.+-rpm$/.test(item.platform)))
      formats = legacyLinuxInstallerExtensions;
    else if (!artifacts.some((item) => /^linux-.+-appimage$/.test(item.platform)))
      formats = previousLinuxInstallerExtensions;
  }
  const buildPlatforms = Object.keys(formats).filter((platform) =>
    artifacts.some((item) => Object.hasOwn(formats[platform], item.platform)),
  );
  const expected = Object.assign({}, ...buildPlatforms.map((platform) => formats[platform]));
  if (
    !validReleasePlatformSet(buildPlatforms, { allowLegacy }) ||
    artifacts.length !== Object.keys(expected).length ||
    new Set(artifacts.map((item) => item.platform)).size !== artifacts.length
  )
    throw Error("A release must contain every required installer exactly once");
  const version = tag.slice(1);
  for (const item of artifacts) {
    if (
      !Object.hasOwn(expected, item.platform) ||
      (item.platform === "android"
        ? !/^\d+\.\d+\.\d+$/.test(item.version)
        : item.version !== version) ||
      (isBetaRelease(tag) && item.preview !== true)
    )
      throw Error("Invalid installer platform or version");
    const url = checkAsset(item, base, clientDownloadURL(item));
    if (!url.endsWith(expected[item.platform])) throw Error("Invalid installer extension");
  }
  if (
    updates.version !== version ||
    !Array.isArray(updates.artifacts) ||
    updates.artifacts.length !== 3 ||
    !updates.artifacts.every(
      (item) => Object.values(platforms).includes(item.target) && item.target,
    )
  )
    throw Error("Signed desktop updates must cover all desktop platforms");
  for (const item of updates.artifacts) checkAsset(item, base, item.url);
  validateClientRelease(
    {
      version,
      notes: updates.notes,
      artifacts: updates.artifacts.map(({ target, url, signature }) => ({
        target,
        url,
        signature,
      })),
    },
    true,
    { allowPrerelease: isBetaRelease(tag) },
  );
  return buildPlatforms;
}

export async function assembleRelease(
  input,
  output,
  repository,
  tag,
  key,
  { sourceSha, mobileVersion, publicOrigin } = {},
) {
  if (!key?.trim()) throw Error("Set LUMO_UPDATER_PUBLIC_KEY to verify release signatures");
  if (!/^[a-f0-9]{40}$/.test(sourceSha || "") || !/^\d+\.\d+\.\d+$/.test(mobileVersion || ""))
    throw Error("Assembly requires the pinned source SHA and mobile version");
  publicOrigin = serviceOrigin(publicOrigin, "LUMO_PUBLIC_ORIGIN");
  const base = releaseBase(repository, tag);
  const latest = { artifacts: [] };
  const updates = { version: tag.slice(1), notes: "", artifacts: [] };
  await mkdir(output, { recursive: true });
  if ((await readdir(output)).length) throw Error("Release assembly output must be empty");
  for (const [platform, target] of Object.entries(platforms)) {
    const directory = resolve(input, platform);
    const source = JSON.parse(await readFile(resolve(directory, "release-source.json"), "utf8"));
    validateReleaseSource(source, {
      sourceSha,
      desktopVersion: tag.slice(1),
      mobileVersion,
      platform,
      kind: "release",
      publicOrigin,
    });
    const local = JSON.parse(await readFile(resolve(directory, "latest.json"), "utf8"));
    const installers = Object.keys(installerExtensions[platform]).map((id) => {
      const installer = local.artifacts.find((item) => item.platform === id);
      if (!installer) throw Error(`Missing installer for ${id}`);
      if (installer.version !== (platform === "android" ? mobileVersion : tag.slice(1)))
        throw Error(`Installer version does not match source: ${id}`);
      return installer;
    });
    const manifests = [...installers];
    if (target) {
      const signed = JSON.parse(await readFile(resolve(directory, "updates.json"), "utf8"));
      const update = signed.artifacts.find((item) => item.target === target);
      if (
        !update ||
        signed.version !== updates.version ||
        (updates.notes && signed.notes !== updates.notes)
      )
        throw Error(`Inconsistent signed update for ${target}`);
      updates.notes = signed.notes;
      manifests.push(update);
    }
    for (const item of manifests) {
      if (clientDownloadURL(item) !== item.url) throw Error("Invalid staged artifact filename");
      const filename = basename(item.url);
      const source = resolve(directory, filename);
      const url = checkAsset(item, base, base + filename);
      await verifyBytes(item, createReadStream(source));
      await copyFile(source, resolve(output, filename));
      if (installers.includes(item))
        latest.artifacts.push({
          ...item,
          ...(isBetaRelease(tag) ? { preview: true } : {}),
          downloadUrl: url,
        });
      else {
        verifyUpdateSignature(key, item, updates.version, await readFile(source));
        updates.artifacts.push({ ...item, url });
        await writeFile(resolve(output, filename + ".sig"), item.signature + "\n");
      }
    }
  }
  validateManifests(latest, updates, base, tag);
  for (const [filename, value] of [
    ["latest.json", latest],
    ["updates.json", updates],
  ])
    await writeFile(resolve(output, filename), JSON.stringify(value, null, 2) + "\n");
  const assets = [];
  for (const name of (await readdir(output)).sort()) {
    const bytes = await readFile(resolve(output, name));
    assets.push({
      name,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  await writeFile(
    resolve(output, "release-provenance.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        repository,
        tag,
        sourceSha,
        desktopVersion: tag.slice(1),
        mobileVersion,
        publicOrigin,
        platforms: Object.keys(platforms),
        assets,
      },
      null,
      2,
    ) + "\n",
  );
  return updates;
}
