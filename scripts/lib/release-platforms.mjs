import {
  linuxDownloadFormats,
  linuxDownloadPlatforms,
} from "../../packages/protocol/client-download.ts";

const existingPlatforms = {
  "mac-arm64": "darwin-aarch64",
  "mac-x64": "darwin-x86_64",
  "windows-x64": "windows-x86_64",
  android: null,
};

export const platforms = {
  ...existingPlatforms,
  ...Object.fromEntries(linuxDownloadPlatforms.map((platform) => [platform, null])),
};

export const installerExtensions = {
  "mac-arm64": { "mac-arm64": ".zip" },
  "mac-x64": { "mac-x64": ".zip" },
  "windows-x64": { "windows-x64": ".exe" },
  android: { android: ".apk" },
  ...Object.fromEntries(
    linuxDownloadPlatforms.map((platform) => [
      platform,
      Object.fromEntries(
        Object.keys(linuxDownloadFormats).map((format) => [`${platform}-${format}`, `.${format}`]),
      ),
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
