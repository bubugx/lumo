import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { desktopReleaseVersion } from "./desktop-release-version.mjs";
import { githubClient, tagCommit, requireVerifiedMain } from "./lib/release-github.mjs";

const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
const automatic = process.env.GITHUB_EVENT_NAME === "workflow_run";
const mode =
  automatic || process.env.GITHUB_EVENT_NAME === "push" ? "publish" : event.inputs?.mode || "draft";
const source = event.inputs?.source || "build";
if (!["check", "draft", "publish", "sync"].includes(mode) || !["build", "archive"].includes(source))
  throw Error("Invalid release mode or source");
if (mode === "check" && source !== "build")
  throw Error("Check mode builds clients; use draft to validate imported release archives");
const api = githubClient(process.env.GITHUB_REPOSITORY);
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const ref = automatic ? event.workflow_run.head_sha : event.inputs?.ref || process.env.GITHUB_SHA;
// Resolve untrusted dispatch input as an argument, never as shell code.
const sha = git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`);
if (!/^[a-f0-9]{40}$/.test(sha)) throw Error("Invalid source commit");
git("merge-base", "--is-ancestor", sha, "origin/main");
const snapshot = (path) => git("show", `${sha}:${path}`);
const { version } = JSON.parse(snapshot("apps/desktop/package.json"));
const tag = "v" + version;
let changed = true;
if (automatic) {
  changed = JSON.parse(git("show", `${sha}^:apps/desktop/package.json`)).version !== version;
}
const result = { sha, version, tag, mode, source, build: false, sync: false };
if (!automatic || changed) {
  // Validate the pinned source, not the workflow_run's default-branch checkout.
  git("checkout", "--detach", sha);
  await desktopReleaseVersion();
  await requireVerifiedMain(
    api,
    process.env.GITHUB_REPOSITORY,
    sha,
    automatic ? event.workflow_run.id : undefined,
  );
  const existingSha = await tagCommit(api, tag);
  if (existingSha && existingSha !== sha)
    throw Error(`Tag ${tag} already belongs to a different source commit`);
  const release = await api(`releases/tags/${tag}`, { missing: true });
  if (release && !release.draft) {
    if (!existingSha || release.prerelease)
      throw Error("Expected a stable published release with a source tag");
    result.sync = ["publish", "sync"].includes(mode);
    result.build = mode === "check";
  } else {
    if (mode === "sync") throw Error("Sync requires an already published release");
    result.build = true;
    result.sync = mode === "publish";
  }
}
for (const [key, value] of Object.entries(result)) {
  if (/[\r\n]/.test(String(value))) throw Error("Invalid workflow output");
  await appendFile(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}
console.log(JSON.stringify(result));
