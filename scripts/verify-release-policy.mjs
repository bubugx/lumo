import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient, tagCommit, versionTag } from "./lib/release-github.mjs";

export const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

export function versionAt(runGit, sha) {
  return JSON.parse(runGit("show", `${sha}:apps/desktop/package.json`)).version;
}

export function assertReleaseChange(runGit, base, sha, tag) {
  const version = tag.slice(1);
  const previous = versionAt(runGit, base);
  if (
    !versionTag.test(tag) ||
    !versionTag.test(`v${previous}`) ||
    versionAt(runGit, sha) !== version
  )
    throw Error("The branch, tag and desktop version must match");
  const nextParts = version.split(".");
  const previousParts = previous.split(".");
  const firstDifference = nextParts.findIndex((part, index) => part !== previousParts[index]);
  if (
    firstDifference < 0 ||
    BigInt(nextParts[firstDifference]) < BigInt(previousParts[firstDifference])
  )
    throw Error("A release must increase the desktop version");
  const allowed = new Set([
    "apps/desktop/version.txt",
    "apps/desktop/package.json",
    "apps/desktop/src-tauri/tauri.conf.json",
    "apps/desktop/src-tauri/Cargo.toml",
    "apps/desktop/src-tauri/Cargo.lock",
    ".release-please-manifest.json",
    "docs/releases/CHANGELOG.md",
    `docs/releases/${version}.json`,
  ]);
  const files = runGit("diff", "--name-only", "--no-renames", "-z", base, sha, "--").split("\0");
  if (files.some((file) => file && !allowed.has(file)))
    throw Error("Merge product changes through their own PRs before preparing a release branch");
}

export async function verifyReleasePull({ event, repository, api, runGit = git }) {
  const pr = event.pull_request;
  if (pr.base.ref !== "main") return;
  const base = pr.base.sha;
  // Compare the merge result to the base so forks based on earlier versions do
  // not appear to change the desktop version when their patch leaves it alone.
  const version = versionAt(runGit, "HEAD");
  if (version === versionAt(runGit, base)) return;
  const tag = `v${version}`;
  if (pr.head.repo?.full_name !== repository || pr.head.ref !== `release/${tag}`)
    throw Error("Desktop version bumps must arrive from the matching release branch");
  assertReleaseChange(runGit, base, "HEAD", tag);
  const release = await api(`releases/tags/${tag}`, { missing: true });
  if (
    !release ||
    release.draft ||
    release.prerelease ||
    (await tagCommit(api, tag)) !== pr.head.sha
  )
    throw Error("Desktop releases merge only after the matching source tag is published");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const name = process.env.GITHUB_EVENT_NAME;
  if (name === "pull_request") {
    const repository = process.env.GITHUB_REPOSITORY;
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
    await verifyReleasePull({ event, repository, api: githubClient(repository) });
  } else if (name === "push" && process.env.GITHUB_REF.startsWith("refs/heads/release/")) {
    const branch = process.env.GITHUB_REF.slice("refs/heads/release/".length);
    if (!versionTag.test(branch) || versionAt(git, "HEAD") !== branch.slice(1))
      throw Error("The release branch name must match the desktop version");
  }
}
