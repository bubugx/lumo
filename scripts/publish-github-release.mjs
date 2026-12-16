import { readFile } from "node:fs/promises";
import { githubClient } from "./lib/release-github.mjs";
import { markReleasePr, publishRelease } from "./lib/release-publication.mjs";

const api = githubClient(process.env.GITHUB_REPOSITORY);
const result = await publishRelease({
  api,
  directory: "work/release-assets",
  repository: process.env.GITHUB_REPOSITORY,
  sourceSha: process.env.LUMO_RELEASE_SHA,
  mode: process.env.MODE,
  notes: await readFile("work/github-release-notes.md", "utf8"),
});
if (process.env.MODE === "publish") await markReleasePr(api, process.env.LUMO_RELEASE_SHA);
console.log(JSON.stringify(result));
