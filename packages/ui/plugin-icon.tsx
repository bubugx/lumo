import { useState } from "react";
import { Puzzle } from "lucide-react";
// Navigation and catalog share the SVGs shipped in official plugin archives.
const officialIcons: Record<string, string> = {
  "lumo.knowledge-studio": new URL("../../plugins/knowledge-studio/icon.svg", import.meta.url).href,
  "lumo.agentplay": new URL("../../plugins/agentplay/icon.svg", import.meta.url).href,
  "lumo.figma": new URL("../../plugins/figma/icon.svg", import.meta.url).href,
  "lumo.requirements": new URL("../../plugins/requirements/icon.svg", import.meta.url).href,
  "lumo.deploy": new URL("../../plugins/deploy/icon.svg", import.meta.url).href,
  "lumo.office": new URL("../../plugins/office/icon.svg", import.meta.url).href,
  "lumo.git-workspace": new URL("../../plugins/git-workspace/icon.svg", import.meta.url).href,
  "lumo.workflow-studio": new URL("../../plugins/workflow-studio/icon.svg", import.meta.url).href,
  "lumo.team-console": new URL("../../plugins/team-console/icon.svg", import.meta.url).href,
};
export function CatalogPluginIcon({
  plugin,
  size = 32,
}: {
  plugin: { id: string; official?: boolean; iconData?: string | null };
  size?: number;
}) {
  const [failed, setFailed] = useState("");
  const officialSrc = plugin.official && officialIcons[plugin.id];
  if (officialSrc)
    return (
      <span
        className="plugin-icon"
        aria-hidden="true"
        style={{
          display: "block",
          width: size,
          height: size,
          flexShrink: 0,
          backgroundColor: "currentColor",
          mask: `url("${officialSrc}") center / contain no-repeat`,
          WebkitMask: `url("${officialSrc}") center / contain no-repeat`,
        }}
      />
    );
  const data = plugin.iconData;
  const src = /^data:image\/(svg\+xml|png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data || "")
    ? data
    : undefined;
  if (!src || failed === src) return <Puzzle size={size} aria-hidden="true" />;
  return (
    <img
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      style={{ display: "block", objectFit: "contain", flexShrink: 0 }}
      onError={() => setFailed(src)}
    />
  );
}
