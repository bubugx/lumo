import { useState } from "react";
import { Puzzle } from "lucide-react";
import type { Plugin } from "../lib/types";
export function PluginIcon({plugin, size = 20}: {plugin: Plugin; size?: number}) {
  const [failed, setFailed] = useState("");
  const src = plugin.iconData;
  if (!src || failed === src || !/^data:image\/(svg\+xml|png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(src)) return <Puzzle size={size} />;
  return <img className="plugin-icon" src={src} width={size} height={size} alt="" aria-hidden="true" draggable={false} onError={() => setFailed(src)} />;
}
