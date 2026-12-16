import { readFile, writeFile } from "node:fs/promises";
import { assembleRelease } from "./github-release.mjs";

const [tag, repository] = process.argv.slice(2);
const updates = await assembleRelease(
  "work/release-builds",
  "work/release-assets",
  repository,
  tag,
  process.env.LUMO_UPDATER_PUBLIC_KEY,
  {
    sourceSha: process.env.LUMO_RELEASE_SHA,
    mobileVersion: JSON.parse(await readFile("apps/mobile/package.json", "utf8")).version,
    publicOrigin: process.env.LUMO_PUBLIC_ORIGIN,
  },
);
await writeFile("work/github-release-notes.md", updates.notes + "\n");
