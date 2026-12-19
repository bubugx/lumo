import { appendFile } from "node:fs/promises";
import { githubClient, requireVerifiedMain } from "./lib/release-github.mjs";
import { prepareRelease } from "./lib/release-publication.mjs";

const repository = process.env.GITHUB_REPOSITORY;
const sourceSha = process.env.LUMO_RELEASE_SHA;
const api = githubClient(repository);
await requireVerifiedMain(api, repository, sourceSha);
const prepared = await prepareRelease({
  api,
  repository,
  sourceSha,
  tag: process.env.TAG,
  mode: process.env.MODE,
  notes: `Preparing clients from verified source ${sourceSha}. Assets will be published after all platform and signature checks pass.`,
});
const result = { tag: prepared.tag, sourceSha, status: prepared.status };
if (process.env.GITHUB_OUTPUT)
  await appendFile(
    process.env.GITHUB_OUTPUT,
    `published=${result.status === "already-published"}\n`,
  );
if (process.env.GITHUB_STEP_SUMMARY)
  await appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `Publication preflight: ${result.status}\n\nSource: ${sourceSha}\n\nCredential: ${process.env.LUMO_PUBLICATION_CREDENTIAL || "configured token"}\n`,
  );
console.log(JSON.stringify(result));
