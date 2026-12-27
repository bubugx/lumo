const legacyPath = /^\/downloads\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const releasePath =
  /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/download\/[A-Za-z0-9_.-]+\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const linuxDownloadPlatforms = ["linux-x64", "linux-arm64"] as const;
export const linuxDownloadFormats = { deb: "DEB", rpm: "RPM", appimage: "AppImage" } as const;

export function githubDownloadURL(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    if (
      url.origin === "https://github.com" &&
      !url.username &&
      !url.password &&
      url.href === url.origin + url.pathname &&
      releasePath.test(url.pathname)
    )
      return url.href;
  } catch {}
}

export function clientDownloadURL(
  artifact: { url?: unknown; downloadUrl?: unknown } | undefined,
): string | undefined {
  if (!artifact || typeof artifact.url !== "string" || !legacyPath.test(artifact.url))
    return undefined;
  if (artifact.downloadUrl === undefined) return artifact.url;
  const url = githubDownloadURL(artifact.downloadUrl);
  if (url?.endsWith("/" + artifact.url.split("/").pop())) return url;
}
