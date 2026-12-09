import { memo, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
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

/** Wake tool runtimes on durable queue changes and keep started processes warm. */
export const PluginRuntimes = memo(function PluginRuntimes({
  plugins,
}: {
  plugins: Plugin[];
}) {
  const [jobs, setJobs] = useState(() => ({
    started: new Set<string>(),
    queued: new Set<string>(),
    wake: 0,
  }));
  const [backgroundReady, setBackgroundReady] = useState(false);
  const tools = plugins.filter((p) => p.enabled && hasTools(p));
  const toolIds = tools
    .map((p) => p.id)
    .sort()
    .join("\n");
  useEffect(() => {
    if (!desktop || !toolIds) return;
    const enabled = new Set(toolIds.split("\n"));
    let stopped = false,
      reading = false,
      refreshAgain = false;
    let unlisten: (() => void) | undefined;
    const refresh = async () => {
      if (stopped) return;
      if (reading) {
        refreshAgain = true;
        return;
      }
      reading = true;
      try {
        const pending = await call<string[]>("plugin_tool_pending");
        if (stopped) return;
        const queued = new Set(pending.filter((id) => enabled.has(id)));
        setJobs((previous) =>
          !queued.size && !previous.queued.size
            ? previous
            : {
                started: new Set([...previous.started, ...queued]),
                queued,
                wake: previous.wake + 1,
              },
        );
      } catch {
        /* The next event or fallback read retries after a transient failure. */
      } finally {
        reading = false;
        if (refreshAgain) {
          refreshAgain = false;
          void refresh();
        }
      }
    };
    void listen("plugin-tool-queued", refresh)
      .then((off) => {
        if (stopped) off();
        else unlisten = off;
      })
      .catch(() => {})
      .finally(refresh);
    // Recover jobs from producers without a watcher notification.
    const timer = setInterval(refresh, 15_000);
    return () => {
      stopped = true;
      unlisten?.();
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
        .filter((p) => jobs.started.has(p.id))
        .map((p) => (
          <PluginHost
            key={"tools:" + p.id}
            plugin={p}
            hidden
            runtimeOnly
            toolWake={jobs.queued.has(p.id) ? jobs.wake : 0}
          />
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
});
