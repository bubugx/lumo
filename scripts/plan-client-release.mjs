import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopReleaseVersion } from "./desktop-release-version.mjs";
import {
  githubClient,
  tagCommit,
  requireVerifiedMain,
  requireReusableBuild,
} from "./lib/release-github.mjs";

export async function planRelease({
  eventName,
  event,
  repository,
  workflowSha,
  api,
  git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim(),
  readVersion = desktopReleaseVersion,
}) {
  const automatic = eventName === "workflow_run";
  const mode = automatic || eventName === "push" ? "publish" : event.inputs?.mode || "draft";
  const source = event.inputs?.source || "build";
  const artifactRunId = event.inputs?.artifact_run_id || "";
  if (
    !["check", "draft", "publish", "sync"].includes(mode) ||
    !["build", "archive"].includes(source)
  )
    throw Error("Invalid release mode or source");
  if (mode === "check" && source !== "build")
    throw Error("Check mode builds clients; use draft to validate imported release archives");
  if (
    artifactRunId &&
    (mode === "check" || source !== "build" || !/^[1-9]\d*$/.test(artifactRunId))
  )
    throw Error(
      "Artifact reuse requires a numeric run ID, source=build and draft, publish or sync mode",
    );
  const ref = automatic ? event.workflow_run.head_sha : event.inputs?.ref || workflowSha;
  // Resolve dispatch input as an argument, never as shell code.
  const sha = git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`);
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error("Invalid source commit");
  git("merge-base", "--is-ancestor", sha, "origin/main");
  const { version } = JSON.parse(git("show", `${sha}:apps/desktop/package.json`));
  const tag = "v" + version;
  const changed =
    !automatic || JSON.parse(git("show", `${sha}^:apps/desktop/package.json`)).version !== version;
  const result = {
    sha,
    tooling_sha: automatic ? sha : workflowSha,
    version,
    tag,
    mode,
    source,
    artifact_run_id: artifactRunId,
    build: false,
    sync: false,
  };
  if (!changed) return result;
  git("checkout", "--detach", sha);
  await readVersion();
  await requireVerifiedMain(api, repository, sha, automatic ? event.workflow_run.id : undefined);
  // Check builds never create or reuse public tags. They can verify a later
  // main commit before the next version is proposed, even while v<version>
  // still identifies the preceding public release.
  if (mode === "check") return { ...result, build: true };
  // Keep automatic releases on the verified source even if main has advanced.
  // Manual recovery can use newer verified tools with the original clients.
  if (result.tooling_sha !== sha) await requireVerifiedMain(api, repository, result.tooling_sha);
  const existingSha = await tagCommit(api, tag);
  if (existingSha && existingSha !== sha)
    throw Error(`Tag ${tag} already belongs to a different source commit`);
  const release = await api(`releases/tags/${tag}`, { missing: true });
  if (release && !release.draft) {
    if (!existingSha || release.prerelease)
      throw Error("Expected a stable published release with a source tag");
    result.sync = ["publish", "sync"].includes(mode);
  } else {
    if (mode === "sync") throw Error("Sync requires an already published release");
    if (artifactRunId) await requireReusableBuild(api, repository, artifactRunId);
    result.build = true;
    result.sync = mode === "publish";
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await planRelease({
    eventName: process.env.GITHUB_EVENT_NAME,
    event: JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8")),
    repository: process.env.GITHUB_REPOSITORY,
    workflowSha: process.env.GITHUB_SHA,
    api: githubClient(process.env.GITHUB_REPOSITORY),
  });
  for (const [key, value] of Object.entries(result)) {
    if (/[\r\n]/.test(String(value))) throw Error("Invalid workflow output");
    await appendFile(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
  console.log(JSON.stringify(result));
}
