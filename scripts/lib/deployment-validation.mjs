import { execFileSync } from "node:child_process";
import { githubClient, requireVerifiedMain } from "./release-github.mjs";

export async function deploymentValidation({
  root,
  mode = "auto",
  repository,
  token,
  expectedSha,
  git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim(),
  api,
}) {
  if (!["auto", "full", "verified"].includes(mode))
    throw Error("Deployment validation must be auto, full or verified");
  if (mode === "full") return { mode: "full", reason: "Full local validation requested" };
  let sourceSha;
  try {
    sourceSha = git("rev-parse", "HEAD");
    if (expectedSha && sourceSha !== expectedSha)
      throw Error("Deployment source changed after CI verification");
    if (
      !/^[a-f0-9]{40}$/.test(sourceSha) ||
      git("status", "--porcelain=v1", "--untracked-files=normal")
    )
      throw Error("CI reuse requires a clean worktree, including untracked source files");
    const remote = git("remote", "get-url", "origin").replace(/\.git$/, "");
    const actual = remote.match(
      /^(?:git@github\.com:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+)$/,
    )?.[1];
    if (!actual || (repository && repository.toLowerCase() !== actual.toLowerCase()))
      throw Error("CI repository does not match the source origin");
    repository = actual;
    await requireVerifiedMain(
      api ||
        githubClient(repository, { token, timeout: 5000, readAttempts: mode === "auto" ? 1 : 3 }),
      repository,
      sourceSha,
    );
    if (
      git("rev-parse", "HEAD") !== sourceSha ||
      git("status", "--porcelain=v1", "--untracked-files=normal")
    )
      throw Error("Deployment source changed while checking CI");
    return {
      mode: "verified",
      sourceSha,
      repository,
      reason: "This exact clean source passed main Verify",
    };
  } catch (error) {
    if (mode === "verified") throw error;
    return { mode: "full", reason: error.message };
  }
}
