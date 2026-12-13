import { writeFile } from "node:fs/promises";
import { assembleRelease } from "./github-release.mjs";

const [tag, repository] = process.argv.slice(2);
const updates = await assembleRelease(
  "work/release-builds",
  "work/release-assets",
  repository,
  tag,
  process.env.LUMO_UPDATER_PUBLIC_KEY,
);
await writeFile("work/github-release-notes.md", updates.notes + "\n");
