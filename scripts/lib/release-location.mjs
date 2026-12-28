import { versionTag } from "./release-version.mjs";

export function releaseBase(repository, tag) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "") || !versionTag.test(tag ?? ""))
    throw Error("Use owner/repository and a tag such as v0.1.60");
  return `https://github.com/${repository}/releases/download/${tag}/`;
}
