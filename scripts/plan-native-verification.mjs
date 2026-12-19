import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient, requireVerifiedMain } from "./lib/release-github.mjs";

export async function nativeVerificationPlan({
  eventName,
  event,
  workflowSha,
  git,
  api,
  repository,
}) {
  if (!["push", "pull_request"].includes(eventName))
    return { run: true, reason: "Manual and merge queue runs perform full native verification" };
  const base = eventName === "push" ? event.before : event.pull_request?.base?.sha;
  if (![base, workflowSha].every((sha) => /^[a-f0-9]{40}$/.test(sha || "") && !/^0+$/.test(sha)))
    return { run: true, reason: "No trustworthy comparison base" };
  let files;
  try {
    files = git("diff", "--name-only", "--no-renames", "-z", base, workflowSha, "--")
      .split("\0")
      .filter(Boolean);
  } catch {
    return { run: true, reason: "Comparison unavailable; require native verification" };
  }
  const native =
    /^(?:apps\/desktop\/src-tauri\/|\.cargo\/|rust-toolchain(?:\.toml)?$|packages\/(?:protocol|native-contract)\/|scripts\/|\.github\/workflows\/verify\.yml$|(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc)$)|\.(?:rs|swift|m|mm|h|c|cpp|toml)$/;
  const nonNative =
    /^(?:docs\/|apps\/desktop\/(?:src|tests|public)\/|apps\/(?:server|web|admin|mobile)\/|packages\/ui\/|[^/]+\.md$)/i;
  const required = files.some((file) => native.test(file) || !nonNative.test(file));
  if (required)
    return {
      run: true,
      reason: "Native or unclassified inputs changed",
      changedFiles: files.length,
    };
  try {
    await requireVerifiedMain(api, repository, base);
  } catch {
    return { run: true, reason: "Unchanged native inputs have no successful main Verify baseline" };
  }
  return {
    run: false,
    reason: `Native inputs match successful main Verify at ${base}`,
    changedFiles: files.length,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await nativeVerificationPlan({
    eventName: process.env.GITHUB_EVENT_NAME,
    event: JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8")),
    workflowSha: process.env.GITHUB_SHA,
    git: (...args) => execFileSync("git", args, { encoding: "utf8" }),
    api: githubClient(process.env.GITHUB_REPOSITORY),
    repository: process.env.GITHUB_REPOSITORY,
  });
  await appendFile(process.env.GITHUB_OUTPUT, `run=${result.run}\n`);
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `Native verification: ${result.run ? "required" : "unchanged since verified baseline"}\n\n${result.reason}\n`,
  );
  console.log(JSON.stringify(result));
}
