import { CatalogPluginIcon } from "@lumo/ui/plugin-icon";
import type { Plugin } from "../lib/types";
export function PluginIcon({ plugin, size = 20 }: { plugin: Plugin; size?: number }) {
  return (
    <CatalogPluginIcon
      plugin={{ id: plugin.id, iconData: plugin.iconData, official: true }}
      size={size}
    />
  );
}
