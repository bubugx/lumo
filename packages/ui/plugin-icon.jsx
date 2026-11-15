import { useState } from "react";
import { Puzzle } from "lucide-react";
// Use the same source assets that are shipped in official plugin archives.
const officialIcons = {
  "lumo.knowledge-studio": new URL(
    "../../plugins/knowledge-studio/icon.svg",
    import.meta.url,
  ).href,
  "lumo.agentplay": new URL("../../plugins/agentplay/icon.svg", import.meta.url)
    .href,
  "lumo.figma": new URL("../../plugins/figma/icon.svg", import.meta.url).href,
  "lumo.requirements": new URL(
    "../../plugins/requirements/icon.svg",
    import.meta.url,
  ).href,
  "lumo.deploy": new URL("../../plugins/deploy/icon.svg", import.meta.url).href,
  "lumo.office": new URL("../../plugins/office/icon.svg", import.meta.url).href,
};
export function CatalogPluginIcon({ plugin, size = 32 }) {
  const [failed, setFailed] = useState("");
  const data = plugin.iconData;
  const src =
    /^data:image\/(svg\+xml|png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(
      data || "",
    )
      ? data
      : plugin.official
        ? officialIcons[plugin.id]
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
