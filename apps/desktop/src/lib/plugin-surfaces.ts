import type { Plugin } from "./types";

/** Compatibility for installed releases predating the sidebar/tool separation.
 * Keep historical plugin IDs out of navigation components. New plugins are
 * driven entirely by their manifest contributions. */
export function pluginContributions(plugin: Plugin) {
  const contributions = plugin.manifest.contributes;
  if (!contributions) return contributions;
  if (plugin.id === "lumo.knowledge-studio" && contributions.tool)
    return {
      ...contributions,
      sidebar: contributions.sidebar || contributions.tool,
      tool: undefined,
    };
  if (plugin.id === "lumo.figma" && contributions.sidebar)
    return {
      ...contributions,
      tool: contributions.tool || contributions.sidebar,
      sidebar: undefined,
    };
  return contributions;
}

export function resolvePluginSurface(
  plugin: Plugin,
  requested: "sidebar" | "tool",
) {
  if (!plugin.enabled || !plugin.manifest.panel) return null;
  const contributions = pluginContributions(plugin);
  if (contributions?.[requested]) return requested;
  if (contributions?.sidebar) return "sidebar";
  if (contributions?.tool) return "tool";
  return null;
}
