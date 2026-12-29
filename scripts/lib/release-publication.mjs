import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { tagCommit } from "./release-github.mjs";
import { releaseBase } from "./release-location.mjs";
import { compareReleaseCore, isBetaRelease, versionTag } from "./release-version.mjs";
import { validReleasePlatformSet } from "./release-platforms.mjs";
import { serviceOrigin } from "../deployment-environment.mjs";

export function validateProvenance(
  provenance,
  { repository, tag, sourceSha, allowLegacy = false },
) {
  releaseBase(repository, tag);
  serviceOrigin(provenance.publicOrigin, "release publicOrigin");
  if (
    provenance.schemaVersion !== 1 ||
    provenance.repository !== repository ||
    provenance.tag !== tag ||
    provenance.desktopVersion !== tag.slice(1) ||
    provenance.sourceSha !== sourceSha ||
    !/^[a-f0-9]{40}$/.test(sourceSha || "") ||
    !/^\d+\.\d+\.\d+$/.test(provenance.mobileVersion || "")
  )
    throw Error("Release provenance does not match its source, tag or repository");
  if (!validReleasePlatformSet(provenance.platforms, { allowLegacy }))
    throw Error("Release provenance must cover every platform exactly once");
  if (
    !Array.isArray(provenance.assets) ||
    !provenance.assets.length ||
    new Set(provenance.assets.map((a) => a.name)).size !== provenance.assets.length ||
    provenance.assets.some(
      (a) =>
        !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(a.name) ||
        a.name === "release-provenance.json" ||
        !Number.isSafeInteger(a.bytes) ||
        a.bytes <= 0 ||
        !/^[a-f0-9]{64}$/.test(a.sha256),
    ) ||
    !["latest.json", "updates.json"].every((name) => provenance.assets.some((a) => a.name === name))
  )
    throw Error("Invalid release asset inventory");
  return provenance;
}

export function assetMatches(actual, expected) {
  return (
    actual?.state === "uploaded" &&
    actual.size === expected.bytes &&
    actual.digest === `sha256:${expected.sha256}`
  );
}

async function publicationRelease(api, tag) {
  const published = await api(`releases/tags/${tag}`, { missing: true });
  if (published) return published;
  // GitHub's tag endpoint excludes drafts. Resume a draft rather than
  // creating a new one after every interrupted upload.
  let draft;
  for (let page = 1; ; page++) {
    const releases = await api(`releases?per_page=100&page=${page}`);
    for (const release of releases) {
      if (release.tag_name !== tag) continue;
      if (!release.draft) return release;
      if (!draft || release.id < draft.id) draft = release;
    }
    if (releases.length < 100) return draft;
  }
}

// Exercise the exact tag and draft writes before allocating any builders. A
// failed build leaves a recoverable private draft at the verified source.
export async function prepareRelease({ api, repository, sourceSha, tag, mode, notes }) {
  releaseBase(repository, tag);
  if (!/^[a-f0-9]{40}$/.test(sourceSha || "") || !["draft", "publish"].includes(mode))
    throw Error("Preparation requires a source SHA and draft or publish mode");
  const existingSha = await tagCommit(api, tag);
  if (existingSha && existingSha !== sourceSha)
    throw Error("Release tag belongs to a different source commit");
  let release = await publicationRelease(api, tag);
  if (release && !existingSha) throw Error("Existing release has no matching source tag");
  if (release && !release.draft) {
    if (Boolean(release.prerelease) !== isBetaRelease(tag))
      throw Error("Published release channel does not match its tag");
    return { tag, sourceSha, status: "already-published", release };
  }
  if (mode === "publish") {
    const repo = await api("");
    if (repo.private) throw Error("Public downloads require a public repository");
    const latest = await api("releases/latest", { missing: true });
    if (latest && /^v\d+\.\d+\.\d+$/.test(latest.tag_name)) {
      if (compareReleaseCore(tag.slice(1), latest.tag_name.slice(1)) <= 0)
        throw Error("New public releases must advance the latest stable version");
    }
  }
  if (!existingSha)
    await api("git/refs", { method: "POST", body: { ref: `refs/tags/${tag}`, sha: sourceSha } });
  if (!release)
    release = await api("releases", {
      method: "POST",
      body: {
        tag_name: tag,
        target_commitish: sourceSha,
        name: `Lumo ${tag}`,
        body: notes,
        draft: true,
        prerelease: isBetaRelease(tag),
      },
    });
  return { tag, sourceSha, status: "draft-ready", release };
}

export async function publishRelease({ api, directory, repository, sourceSha, mode, notes }) {
  if (!["draft", "publish"].includes(mode))
    throw Error("Publication mode must be draft or publish");
  const bytes = await readFile(resolve(directory, "release-provenance.json"));
  const provenance = validateProvenance(JSON.parse(bytes), {
    repository,
    sourceSha,
    tag: JSON.parse(bytes).tag,
  });
  const { tag } = provenance;
  const files = [
    ...provenance.assets,
    {
      name: "release-provenance.json",
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  ];
  const localNames = (await readdir(directory)).sort();
  if (JSON.stringify(localNames) !== JSON.stringify(files.map((a) => a.name).sort()))
    throw Error("Unexpected or missing local release assets");
  for (const file of files) {
    const content = await readFile(resolve(directory, file.name));
    if (
      content.length !== file.bytes ||
      createHash("sha256").update(content).digest("hex") !== file.sha256
    )
      throw Error(`Local release asset changed after verification: ${file.name}`);
  }
  const { release } = await prepareRelease({ api, repository, sourceSha, tag, mode, notes });
  const listAssets = async () => {
    const assets = [];
    for (let page = 1; ; page++) {
      const batch = await api(`releases/${release.id}/assets?per_page=100&page=${page}`);
      assets.push(...batch);
      if (batch.length < 100) return assets;
    }
  };
  if (release && !release.draft) {
    const assets = await listAssets();
    if (
      Boolean(release.prerelease) !== isBetaRelease(tag) ||
      assets.length !== files.length ||
      files.some(
        (file) =>
          !assetMatches(
            assets.find((a) => a.name === file.name),
            file,
          ),
      )
    )
      throw Error("Published releases are immutable; use a new version for different content");
    return { tag, sourceSha, status: "already-published" };
  }
  await api(`releases/${release.id}`, {
    method: "PATCH",
    body: { tag_name: tag, target_commitish: sourceSha, name: `Lumo ${tag}`, body: notes },
  });
  const assets = await listAssets();
  // Drafts are recoverable. Public releases are never edited or clobbered.
  for (const asset of assets) {
    const expected = files.find((file) => file.name === asset.name);
    if (!expected || !assetMatches(asset, expected))
      await api(`releases/assets/${asset.id}`, { method: "DELETE" });
  }
  for (const file of files) {
    if (
      assetMatches(
        assets.find((a) => a.name === file.name),
        file,
      )
    )
      continue;
    await api(`releases/${release.id}/assets?name=${encodeURIComponent(file.name)}`, {
      upload: true,
      method: "POST",
      body: await readFile(resolve(directory, file.name)),
    });
  }
  const uploaded = await listAssets();
  if (
    uploaded.length !== files.length ||
    files.some(
      (file) =>
        !assetMatches(
          uploaded.find((asset) => asset.name === file.name),
          file,
        ),
    )
  )
    throw Error("Release upload did not preserve the complete verified asset inventory");
  if (mode === "publish") {
    const published = await api(`releases/${release.id}`, {
      method: "PATCH",
      body: {
        tag_name: tag,
        target_commitish: sourceSha,
        draft: false,
        prerelease: isBetaRelease(tag),
        make_latest: isBetaRelease(tag) ? "false" : "true",
      },
    });
    if (
      published.id !== release.id ||
      published.tag_name !== tag ||
      published.draft ||
      Boolean(published.prerelease) !== isBetaRelease(tag) ||
      !published.published_at
    )
      throw Error("Published release does not retain the verified tag or publication channel");
  }
  return { tag, sourceSha, status: mode === "publish" ? "published" : "draft" };
}

export async function markReleasePr(api, sha) {
  const pulls = await api(`commits/${sha}/pulls`);
  for (const pr of pulls) {
    if (
      !pr.merged_at ||
      pr.merge_commit_sha !== sha ||
      pr.base?.ref !== "main" ||
      !pr.labels?.some((label) => label.name === "autorelease: pending")
    )
      continue;
    await api(`issues/${pr.number}/labels`, {
      method: "POST",
      body: { labels: ["autorelease: tagged"] },
    });
    await api(`issues/${pr.number}/labels/${encodeURIComponent("autorelease: pending")}`, {
      method: "DELETE",
      missing: true,
    });
  }
}

export async function retireBetaRelease(api, stableTag) {
  if (!versionTag.test(stableTag) || isBetaRelease(stableTag))
    throw Error("Beta retirement requires a stable release tag");
  const tag = `${stableTag}-beta`;
  const beta = await api(`releases/tags/${tag}`, { missing: true });
  if (!beta || beta.draft) return false;
  if (beta.tag_name !== tag || !beta.prerelease || !Number.isSafeInteger(beta.id) || beta.id <= 0)
    throw Error("Expected the matching GitHub prerelease");
  const archived = await api(`releases/${beta.id}`, {
    method: "PATCH",
    body: { draft: true },
  });
  if (archived.id !== beta.id || archived.tag_name !== tag || !archived.draft)
    throw Error("GitHub did not close the matching prerelease");
  return true;
}
