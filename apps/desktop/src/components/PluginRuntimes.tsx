import { useEffect, useState } from "react";
import { call, desktop } from "../lib/bridge";
import type { Plugin } from "../lib/types";
import { lazyView } from "./lazy-view";

const PluginHost = lazyView(() =>
  import("./PluginHost").then((m) => ({ default: m.PluginHost })),
);
const hasTools = (plugin: Plugin) =>
  !!plugin.manifest.contributes?.agentTools?.some(
    (t) => t.method === "plugin.command",
  );

/** Poll metadata once for all tool plugins; start their isolated process only
 * when a queued job needs it. Keep the process so later calls reuse warm code. */
export function PluginRuntimes({ plugins }: { plugins: Plugin[] }) {
  const [started, setStarted] = useState<Set<string>>(() => new Set());
  const [backgroundReady, setBackgroundReady] = useState(false);
  const tools = plugins.filter((p) => p.enabled && hasTools(p));
  const toolIds = tools
    .map((p) => p.id)
    .sort()
    .join("\n");
  useEffect(() => {
    if (!desktop || !toolIds) return;
    let stopped = false,
      polling = false;
    const poll = async () => {
      if (polling || stopped) return;
      polling = true;
      try {
        const pending = await call<string[]>("plugin_tool_pending");
        const ids = pending.filter((id) => toolIds.split("\n").includes(id));
        if (!stopped && ids.length)
          setStarted((previous) =>
            ids.every((id) => previous.has(id))
              ? previous
              : new Set([...previous, ...ids]),
          );
      } catch {
        /* A subsequent poll recovers transient native failures. */
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = setInterval(poll, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [toolIds]);
  useEffect(() => {
    // Let the first workbench frame paint before optional background extensions.
    const timer = setTimeout(() => setBackgroundReady(true), 350);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      {tools
        .filter((p) => started.has(p.id))
        .map((p) => (
          <PluginHost key={"tools:" + p.id} plugin={p} hidden runtimeOnly />
        ))}
      {backgroundReady &&
        plugins
          .filter(
            (p) =>
              p.enabled &&
              !hasTools(p) &&
              !p.manifest.contributes?.sidebar &&
              !p.manifest.contributes?.tool,
          )
          .map((p) => <PluginHost key={p.id} plugin={p} hidden />)}
    </>
  );
}
