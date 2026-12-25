import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { githubClient, tagCommit, versionTag } from "./lib/release-github.mjs";

export async function mergeClientRelease({ api, repository, branch, sha, tag }) {
  if (!versionTag.test(tag) || branch !== `release/${tag}` || !/^[a-f0-9]{40}$/.test(sha))
    throw Error("Invalid release back-merge source");
  const release = await api(`releases/tags/${tag}`);
  if (release.draft || release.prerelease || (await tagCommit(api, tag)) !== sha)
    throw Error("The published release must point to the verified source");

  const owner = repository.split("/")[0];
  const requests = await api(
    `pulls?state=all&base=main&head=${encodeURIComponent(`${owner}:${branch}`)}`,
  );
  const matching = requests.filter((pr) => pr.head.repo?.full_name === repository);
  const open = matching.find((pr) => pr.state === "open");
  let merged = matching.find((pr) => pr.merged_at && pr.head.sha === sha);
  if (!merged) {
    const tip = await api(`git/ref/heads/${branch}`);
    if (tip.object?.sha !== sha) throw Error("The release branch moved after it was tagged");
    const pr =
      open ??
      (await api("pulls", {
        method: "POST",
        body: {
          base: "main",
          head: branch,
          title: `chore(release): merge ${tag}`,
          body: `Published and verified ${release.html_url} from \`${sha}\`. Merge the tagged source into main.`,
        },
      }));
    if (pr.draft || pr.head.sha !== sha)
      throw Error(`Pull request #${pr.number} must be ready and match ${tag}`);
    const result = await api(`pulls/${pr.number}/merge`, {
      method: "PUT",
      body: { merge_method: "merge", sha },
    });
    if (!result.merged) throw Error(`Pull request #${pr.number}: ${result.message}`);
    merged = { ...pr, merge_commit_sha: result.sha };
  }

  // Merges made with GITHUB_TOKEN do not trigger the normal push workflow.
  const runs = await api(
    `actions/workflows/verify.yml/runs?branch=main&head_sha=${merged.merge_commit_sha}&per_page=20`,
  );
  if (!runs.workflow_runs.some((run) => run.status !== "completed" || run.conclusion === "success"))
    await api("actions/workflows/verify.yml/dispatches", {
      method: "POST",
      body: { ref: "main" },
    });
  return merged.html_url;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repository = process.env.GITHUB_REPOSITORY;
  const url = await mergeClientRelease({
    api: githubClient(repository),
    repository,
    branch: process.env.RELEASE_BRANCH,
    sha: process.env.RELEASE_SHA,
    tag: process.env.RELEASE_TAG,
  });
  console.log(`Merged the published release through ${url}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      `Merged the published release through ${url}\n`,
    );
}
