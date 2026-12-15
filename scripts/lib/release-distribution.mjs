import { createHash } from "node:crypto";
import { clientDownloadURL } from "@lumo/protocol/client-download";
import { releaseBase, validateManifests, verifyBytes } from "../github-release.mjs";
import { verifyUpdateSignature } from "../update-signature.mjs";
import { assetMatches, validateProvenance } from "./release-publication.mjs";
import { tagCommit } from "./release-github.mjs";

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
  if (release.draft || release.prerelease || release.tag_name !== tag || !release.published_at)
    throw Error("Expected a publicly available stable GitHub release");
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
  validateManifests(latest, updates, base, tag);
  let provenance;
  if (assets.has("release-provenance.json")) {
    provenance = validateProvenance(await metadata("release-provenance.json"), {
      repository,
      tag,
      sourceSha,
    });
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
  const get = async (url) => {
    const response = await request(new URL(url, origin), { signal: AbortSignal.timeout(300_000) });
    if (!response.ok)
      throw Error(`Public distribution request failed (HTTP ${response.status}): ${url}`);
    return response;
  };
  if ((await (await get("/health")).json()).ok !== true)
    throw Error("Public API health check failed");
  onCheck("Public HTTPS API health");
  const site = await (await get("/downloads/latest.json")).json();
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
  for (const [url, { expected, signatures }] of downloads) {
    const response = await get(url);
    if (!signatures.length) await verifyBytes(expected, response.body);
    else {
      const chunks = [];
      async function* collect() {
        for await (const chunk of response.body) {
          chunks.push(Buffer.from(chunk));
          yield chunk;
        }
      }
      await verifyBytes(expected, collect());
      const bytes = Buffer.concat(chunks);
      for (const item of signatures) verifyUpdateSignature(publicKey, item, updates.version, bytes);
    }
    onCheck(`Verified public download: ${new URL(url).pathname.split("/").pop()}`);
  }
  for (const item of updates.artifacts) {
    const [os, arch] = item.target.split("-");
    const path = `/v1/client-updates/${os}/${arch}/`;
    const feed = await (await get(path + "0.0.0")).json();
    if (
      feed.version !== updates.version ||
      feed.url !== item.url ||
      feed.signature !== item.signature
    )
      throw Error(`Update feed differs from the signed release: ${item.target}`);
    const current = await request(new URL(path + updates.version, origin), {
      signal: AbortSignal.timeout(30_000),
    });
    if (current.status !== 204)
      throw Error(`Current version unexpectedly receives an update: ${item.target}`);
    onCheck(`Verified update feed and current-version response: ${item.target}`);
  }
}
