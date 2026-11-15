import { useEffect, useState } from "react";
import type { Plugin } from "../lib/types";
import { useHub } from "../lib/store";
import { lazyView } from "./lazy-view";
const PluginHost = lazyView(() =>
  import("./PluginHost").then((m) => ({ default: m.PluginHost })),
);

const warmPageLimit = 6;

/** Keep recently opened pages warm, without starting unvisited plugins. Inactive views receive a
 * visibility event and hide their native surface; eviction closes the process. */
export function PluginPages({
  plugins,
  activeId,
}: {
  plugins: Plugin[];
  activeId: string;
}) {
  const [cache, setCache] = useState<{ order: string[]; recent: string[] }>({
    order: [],
    recent: [],
  });
  const enabled = plugins.filter((p) => p.enabled);
  const active = enabled.find((p) => p.id === activeId);
  const recent = [
    ...(active ? [active.id] : []),
    ...cache.recent.filter(
      (id) => id !== active?.id && enabled.some((p) => p.id === id),
    ),
  ].slice(0, warmPageLimit);
  // Recency controls eviction, never DOM order. Moving a retained iframe to
  // another sibling position can reload its browsing context in WebKit.
  const ids = [
    ...cache.order.filter((id) => recent.includes(id)),
    ...recent.filter((id) => !cache.order.includes(id)),
  ];
  const key = recent.join("\n");
  useEffect(() => {
    setCache((previous) =>
      previous.recent.join("\n") === key ? previous : { order: ids, recent },
    );
  }, [key]);
  useEffect(() => {
    if (activeId && !active)
      useHub
        .getState()
        .update({ page: "workbench", pluginId: "", pluginSurface: "" });
  }, [activeId, active?.id]);
  return (
    <>
      {ids.map((id) => {
        const visible = id === activeId;
        return (
          <section
            key={id}
            data-plugin-page={id}
            className="plugin-page"
            style={{ display: visible ? undefined : "none" }}
            aria-hidden={!visible}
          >
            <div className="plugin-page-content">
              <PluginHost
                plugin={enabled.find((p) => p.id === id)!}
                visible={visible}
              />
            </div>
          </section>
        );
      })}
    </>
  );
}
