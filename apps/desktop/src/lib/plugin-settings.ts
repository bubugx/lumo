import type { Plugin } from "./types";

/** User-owned settings survive asset replacement; packages cannot supply them. */
export function preservePluginSettings(installed: Plugin | undefined, replacement: Plugin): Plugin {
  const assets = { ...replacement };
  delete assets.settings;
  return installed?.settings ? { ...assets, settings: { ...installed.settings } } : assets;
}
