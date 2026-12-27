const existingPlatforms = {
  "mac-arm64": "darwin-aarch64",
  "mac-x64": "darwin-x86_64",
  "windows-x64": "windows-x86_64",
  android: null,
};

const linuxPlatforms = ["linux-x64", "linux-arm64"];
const linuxFormats = ["deb", "rpm", "appimage"];

export const platforms = {
  ...existingPlatforms,
  ...Object.fromEntries(linuxPlatforms.map((platform) => [platform, null])),
};

export const installerExtensions = {
  "mac-arm64": { "mac-arm64": ".zip" },
  "mac-x64": { "mac-x64": ".zip" },
  "windows-x64": { "windows-x64": ".exe" },
  android: { android: ".apk" },
  ...Object.fromEntries(
    linuxPlatforms.map((platform) => [
      platform,
      Object.fromEntries(linuxFormats.map((format) => [`${platform}-${format}`, `.${format}`])),
    ]),
  ),
};

export function validReleasePlatformSet(actual, { allowLegacy = false } = {}) {
  if (!Array.isArray(actual)) return false;
  const expected = Object.keys(platforms);
  const legacy = Object.keys(existingPlatforms);
  return [expected, ...(allowLegacy ? [legacy] : [])].some(
    (set) => actual.length === set.length && set.every((platform) => actual.includes(platform)),
  );
}
