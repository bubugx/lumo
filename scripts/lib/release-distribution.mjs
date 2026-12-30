import { createHash } from "node:crypto";
import { clientDownloadURL } from "../../packages/protocol/client-download.ts";
import { releaseBase, validateManifests, verifyBytes } from "../github-release.mjs";
import { verifyUpdateSignature } from "../update-signature.mjs";
import { assetMatches, validateProvenance } from "./release-publication.mjs";
import { tagCommit } from "./release-github.mjs";
import { isBetaRelease } from "./release-version.mjs";
import { mapConcurrent, readWithRetry } from "./release-io.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function publishedRelease({
  api,
  repository,
  tag,
  expectedSourceSha,
  expectedOrigin,
}) {
  const base = releaseBase(repository, tag);
  const sourceSha = await tagCommit(api, tag);
  if (!sourceSha || (expectedSourceSha && sourceSha !== expectedSourceSha))
    throw Error("Published tag does not match the requested source commit");
  const release = await api(`releases/tags/${tag}`);
  if (
    release.draft ||
    Boolean(release.prerelease) !== isBetaRelease(tag) ||
    release.tag_name !== tag ||
    !release.published_at
  )
    throw Error("Expected a public GitHub release matching the requested channel");
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]));
  if (assets.size !== release.assets.length) throw Error("Duplicate release assets");
  const metadata = async (name) => {
    const asset = assets.get(name);
    if (!Number.isSafeInteger(asset?.id) || asset.id <= 0)
      throw Error(`Missing release metadata: ${name}`);
    const bytes = await api(`releases/assets/${asset.id}`, { binary: true });
    if (!assetMatches(asset, { bytes: bytes.length, sha256: digest(bytes) }))
      throw Error(`Release metadata checksum mismatch: ${name}`);
    return JSON.parse(bytes);
  };
  const [latest, updates] = await Promise.all([metadata("latest.json"), metadata("updates.json")]);
  const buildPlatforms = validateManifests(latest, updates, base, tag, { allowLegacy: true });
  let provenance;
  if (assets.has("release-provenance.json")) {
    provenance = validateProvenance(await metadata("release-provenance.json"), {
      repository,
      tag,
      sourceSha,
      allowLegacy: true,
    });
    if (
      provenance.platforms.length !== buildPlatforms.length ||
      provenance.platforms.some((platform) => !buildPlatforms.includes(platform))
    )
      throw Error("Published installers differ from release provenance");
    if (expectedOrigin && provenance.publicOrigin !== expectedOrigin)
      throw Error("Published clients were built for a different public origin");
    if (
      assets.size !== provenance.assets.length + 1 ||
      provenance.assets.some((file) => !assetMatches(assets.get(file.name), file))
    )
      throw Error("Published release inventory changed");
  } else if (expectedSourceSha) {
    // Historical operator releases remain readable; automated synchronization
    // always supplies a SHA and requires the new provenance contract.
    throw Error("Automated synchronization requires release-provenance.json");
  }
  for (const item of [...latest.artifacts, ...updates.artifacts]) {
    const name = new URL(item.downloadUrl || item.url).pathname.split("/").pop();
    if (
      !assetMatches(assets.get(name), item) ||
      assets.get(name).browser_download_url !== (item.downloadUrl || item.url)
    )
      throw Error(`Published artifact checksum or URL mismatch: ${name}`);
  }
  if (provenance) {
    const android = latest.artifacts.find((a) => a.platform === "android");
    if (android.version !== provenance.mobileVersion)
      throw Error("Android version differs from source provenance");
  }
  return { latest, updates, provenance, sourceSha };
}

export async function verifyDistribution({
  latest,
  updates,
  origin,
  publicKey,
  fetch: request = fetch,
  onCheck = () => {},
}) {
  if (!publicKey?.trim())
    throw Error("Set LUMO_UPDATER_PUBLIC_KEY for public distribution verification");
  const json = (url) => readWithRetry(new URL(url, origin), { fetch: request });
  if ((await json("/health")).ok !== true) throw Error("Public API health check failed");
  onCheck("Public HTTPS API health");
  const beta = isBetaRelease(updates.version);
  const site = await json(beta ? "/downloads/preview.json" : "/downloads/latest.json");
  for (const item of latest.artifacts) {
    const published = site.artifacts?.find((a) => a.platform === item.platform);
    if (
      !published ||
      published.version !== item.version ||
      published.sha256 !== item.sha256 ||
      published.bytes !== item.bytes ||
      clientDownloadURL(published) !== clientDownloadURL(item)
    )
      throw Error(`Website download manifest differs: ${item.platform}`);
  }
  onCheck("Website download manifest matches the published release");
  const downloads = new Map();
  for (const item of [...latest.artifacts, ...updates.artifacts]) {
    const url = item.downloadUrl || item.url;
    const entry = downloads.get(url) || { expected: item, signatures: [] };
    if (entry.expected.bytes !== item.bytes || entry.expected.sha256 !== item.sha256)
      throw Error("Conflicting artifact metadata for the same download URL");
    if (item.signature) entry.signatures.push(item);
    downloads.set(url, entry);
  }
  await mapConcurrent(
    [...downloads],
    2,
    async ([url, { expected, signatures }], _index, signal) => {
      const bytes = await readWithRetry(url, {
        fetch: request,
        timeout: 300_000,
        signal,
        consume: async (response) => {
          if (!signatures.length) return verifyBytes(expected, response.body);
          const chunks = [];
          async function* collect() {
            for await (const chunk of response.body) {
              chunks.push(Buffer.from(chunk));
              yield chunk;
            }
          }
          await verifyBytes(expected, collect());
          return Buffer.concat(chunks);
        },
      });
      for (const item of signatures) verifyUpdateSignature(publicKey, item, updates.version, bytes);
      onCheck(`Verified public download: ${new URL(url).pathname.split("/").pop()}`);
    },
  );
  for (const item of updates.artifacts) {
    const [os, arch] = item.target.split("-");
    const path = `/v1/client-updates/${os}/${arch}/`;
    if (beta) {
      const feed = await readWithRetry(new URL(path + "0.0.0", origin), {
        fetch: request,
        consume: (response) => (response.status === 204 ? null : response.json()),
      });
      if (feed?.version && feed.version.includes("-"))
        throw Error(`Stable update feed contains a beta: ${item.target}`);
      onCheck(`Verified stable feed excludes beta releases: ${item.target}`);
    }
    const channel = beta ? "?channel=beta" : "";
    const feed = await json(path + "0.0.0" + channel);
    if (
      feed.version !== updates.version ||
      feed.url !== item.url ||
      feed.signature !== item.signature
    )
      throw Error(`Update feed differs from the signed release: ${item.target}`);
    const current = await readWithRetry(new URL(path + updates.version + channel, origin), {
      fetch: request,
      consume: (response) => response.status,
    });
    if (current !== 204)
      throw Error(`Current version unexpectedly receives an update: ${item.target}`);
    onCheck(`Verified update feed and current-version response: ${item.target}`);
  }
}
