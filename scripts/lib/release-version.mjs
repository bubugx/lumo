const core = /(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)/.source;
export const desktopVersion = new RegExp(`^${core}(?:-beta)?$`);
export const versionTag = new RegExp(`^v${desktopVersion.source.slice(1)}`);
export const isBetaRelease = (versionOrTag) => versionOrTag.endsWith("-beta");

export function compareReleaseCore(left, right) {
  const parts = (version) =>
    version
      .replace(/-beta$/, "")
      .split(".")
      .map(BigInt);
  const a = parts(left);
  const b = parts(right);
  const index = a.findIndex((part, i) => part !== b[i]);
  return index === -1 ? 0 : a[index] > b[index] ? 1 : -1;
}
