import { create } from "zustand";

/** A click grants one panel access to one file in that conversation only. */
export const usePluginArtifact = create<{
  pluginId: string;
  sessionId: string;
  path: string;
  revision: number;
}>(() => ({ pluginId: "", sessionId: "", path: "", revision: 0 }));

export function isDesignArtifact(path: string) {
  return /\.(design|fig|sketch)$/i.test(path);
}
