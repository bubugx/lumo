const existingPlatforms = {
  "mac-arm64": "darwin-aarch64",
  "mac-x64": "darwin-x86_64",
  "windows-x64": "windows-x86_64",
  android: null,
};

const linuxPlatforms = ["linux-x64", "linux-arm64"];

export const platforms = {
  ...existingPlatforms,
  ...Object.fromEntries(linuxPlatforms.map((platform) => [platform, null])),
};

function withLinuxInstallers(linuxFormats) {
  return {
    "mac-arm64": { "mac-arm64": ".zip" },
    "mac-x64": { "mac-x64": ".zip" },
    "windows-x64": { "windows-x64": ".exe" },
    android: { android: ".apk" },
    ...Object.fromEntries(
      linuxPlatforms.map((platform) => [
        platform,
        Object.fromEntries(
          Object.entries(linuxFormats).map(([format, suffix]) => [`${platform}-${format}`, suffix]),
        ),
      ]),
    ),
  };
}

const serverFormats = { deb: ".deb", "tar-gz": ".tar.gz" };
export const installerExtensions = withLinuxInstallers({ ...serverFormats, appimage: ".appimage" });
export const previousLinuxInstallerExtensions = withLinuxInstallers(serverFormats);
export const legacyLinuxInstallerExtensions = withLinuxInstallers({
  deb: ".deb",
  rpm: ".rpm",
  appimage: ".appimage",
});

export function validReleasePlatformSet(actual, { allowLegacy = false } = {}) {
  if (!Array.isArray(actual)) return false;
  const expected = Object.keys(platforms);
  const legacy = Object.keys(existingPlatforms);
  return [expected, ...(allowLegacy ? [legacy] : [])].some(
    (set) => actual.length === set.length && set.every((platform) => actual.includes(platform)),
  );
}
