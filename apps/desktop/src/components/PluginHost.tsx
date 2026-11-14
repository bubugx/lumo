import { Channel } from "@tauri-apps/api/core";
import { syncPluginState } from "../lib/plugin-state-sync";
import { pluginDocument } from "../lib/plugins/sandbox";
import { useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { call, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import type { Plugin } from "../lib/types";
import { PluginDispatcher } from "../lib/plugins/dispatcher";
import type { ToolJob } from "../lib/plugins/runtime-policy";
import { usePluginArtifact } from "../lib/plugin-artifact";
export function PluginHost({
  plugin,
  hidden = false,
  visible = true,
  runtimeOnly = false,
}: {
  plugin: Plugin;
  hidden?: boolean;
  visible?: boolean;
  runtimeOnly?: boolean;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [runtimeGeneration, setRuntimeGeneration] = useState(0);
  const [phase, setPhase] = useState<"starting" | "data" | "ready" | "error">(
    "starting",
  );
  const [loadError, setLoadError] = useState("");
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (phase === "ready" || phase === "error") return;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [phase, plugin.id, runtimeGeneration]);
  const tokenRef = useRef("");
  const activeJob = useRef<ToolJob | null>(null);
  const jobStarted = useRef(0);
  useEffect(() => {
    if (!runtimeOnly || !loaded) return;
    let stopped = false,
      polling = false;
    const poll = async () => {
      if (stopped || polling) return;
      if (activeJob.current) {
        if (Date.now() - jobStarted.current > 46000) {
          activeJob.current = null;
          setLoaded(false);
          setRuntimeGeneration((g) => g + 1);
        }
        return;
      }
      polling = true;
      try {
        const job = await call<ToolJob | null>("plugin_tool_runtime", {
          pluginId: plugin.id,
          action: "claim",
          args: {},
        });
        if (job && !stopped) {
          activeJob.current = job;
          jobStarted.current = Date.now();
          try {
            await call("plugin_tool_runtime", {
              pluginId: plugin.id,
              action: "authorize",
              args: job,
            });
          } catch {
            await call("plugin_tool_runtime", {
              pluginId: plugin.id,
              action: "respond",
              args: { ...job, error: "插件会话授权已撤销" },
            });
            if (activeJob.current?.claim === job.claim)
              activeJob.current = null;
            return;
          }
          if (stopped) return;
          ref.current?.contentWindow?.postMessage(
            { token: tokenRef.current, event: "tools.request", detail: job },
            "*",
          );
        }
      } catch {
        /* A disabled plugin is unmounted by the store. */
      } finally {
        polling = false;
      }
    };
    const timer = setInterval(poll, 700);
    void poll();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [runtimeOnly, loaded, plugin.id]);
  const syncVisibility = () =>
    ref.current?.contentWindow?.postMessage(
      {
        token: tokenRef.current,
        event: "surface.changed",
        detail: { visible: visible && !hidden },
      },
      "*",
    );
  useEffect(() => {
    if (loaded) syncVisibility();
  }, [visible, hidden, loaded]);
  const syncTheme = () => {
    const root = window.document.documentElement;
    const styles = getComputedStyle(root);
    const names = [
      "surface",
      "soft",
      "text",
      "muted",
      "border",
      "accent",
      "on-accent",
    ];
    ref.current?.contentWindow?.postMessage(
      {
        token: tokenRef.current,
        theme: Object.fromEntries(
          names.map((name) => [
            `--${name}`,
            styles.getPropertyValue(`--${name}`).trim(),
          ]),
        ),
        scheme: root.dataset.theme,
      },
      "*",
    );
  };
  const [document, setDocument] = useState("");
  useEffect(() => {
    setLoaded(false);
    setPhase("starting");
    setLoadError("");
    setSlow(false);
    const token = crypto.randomUUID();
    tokenRef.current = token;
    activeJob.current = null;
    setDocument(pluginDocument(plugin, token, runtimeOnly, window.document));
    const dispatcher = new PluginDispatcher(plugin.id, runtimeOnly, {
      getState: useHub.getState,
      syncState: syncPluginState,
      call,
      activeJob: () => activeJob.current,
      completeJob: (job) => {
        if (activeJob.current?.claim === job.claim) activeJob.current = null;
      },
      createChannel: () => new Channel<Record<string, unknown>>(),
      postEvent: (event, detail) =>
        ref.current?.contentWindow?.postMessage({ token, event, detail }, "*"),
      emit: (event, detail) =>
        window.dispatchEvent(new CustomEvent(event, { detail })),
      storage: {
        getItem: (key) => localStorage.getItem(key),
        removeItem: (key) => localStorage.removeItem(key),
      },
    });
    const handler = async (e: MessageEvent) => {
      if (
        e.source !== ref.current?.contentWindow ||
        !e.data?.lumo ||
        e.data.token !== token
      )
        return;
      if (e.data.event === "runtime.status") {
        if (["data", "ready", "error"].includes(e.data.phase)) {
          setPhase(e.data.phase);
          if (e.data.phase === "error")
            setLoadError(String(e.data.error || "插件启动失败"));
        }
        return;
      }
      const { id, method, args } = e.data;

      try {
        const result = await dispatcher.invoke(method, args);
        ref.current?.contentWindow?.postMessage({ token, id, result }, "*");
      } catch (error) {
        ref.current?.contentWindow?.postMessage(
          { token, id, error: errorText(error) },
          "*",
        );
      }
    };
    const unsubscribe = useHub.subscribe((state, previous) => {
      if (
        state.sessions !== previous.sessions ||
        state.roles !== previous.roles ||
        state.activeSession !== previous.activeSession
      ) {
        if (plugin.manifest.permissions.includes("session.read"))
          ref.current?.contentWindow?.postMessage(
            { token, event: "collaboration.changed" },
            "*",
          );
      }
      if (
        state.activeSession !== previous.activeSession ||
        state.page !== previous.page
      ) {
        ref.current?.contentWindow?.postMessage(
          { token, event: "context.changed" },
          "*",
        );
      }
      if (
        state.resources !== previous.resources &&
        plugin.manifest.permissions.includes("knowledge.read")
      ) {
        ref.current?.contentWindow?.postMessage(
          { token, event: "knowledge.changed" },
          "*",
        );
      }
    });
    window.addEventListener("message", handler);
    const unsubscribeArtifact = usePluginArtifact.subscribe((request) => {
      if (!runtimeOnly && request.pluginId === plugin.id)
        ref.current?.contentWindow?.postMessage({token, event:"artifact.changed"}, "*");
    });
    const requirementsChanged = () =>
      ref.current?.contentWindow?.postMessage(
        { token, event: "requirements.changed" },
        "*",
      );
    window.addEventListener("lumo:requirements-change", requirementsChanged);
    window.addEventListener("lumo:theme-change", syncTheme);
    return () => {
      dispatcher.dispose();
      unsubscribe();
      unsubscribeArtifact();
      window.removeEventListener(
        "lumo:requirements-change",
        requirementsChanged,
      );
      window.removeEventListener("message", handler);
      window.removeEventListener("lumo:theme-change", syncTheme);
    };
  }, [
    plugin.id,
    plugin.script,
    plugin.panelHtml,
    plugin.enabled,
    runtimeOnly,
    runtimeGeneration,
  ]);
  // Mount the frame with its complete document. Navigating an initial empty
  // srcdoc can race with its replacement and leave some engines on a blank page.
  // Forms need local submit events; CSP form-action 'none' blocks navigation.
  const waiting = phase !== "ready";
  return (
    <div
      className={hidden ? "plugin-hidden" : "plugin-runtime-container"}
      aria-busy={waiting && phase !== "error"}
    >
      {waiting && !hidden && (
        <div
          className="plugin-runtime-loading"
          role={phase === "error" ? "alert" : "status"}
          aria-label="正在加载插件"
        >
          <div className="plugin-runtime-status">
            {phase !== "error" && (
              <LoaderCircle
                size={24}
                className="plugin-runtime-spinner"
                aria-hidden="true"
              />
            )}
            <strong>
              {phase === "error"
                ? `${plugin.manifest.name}未能打开`
                : phase === "data"
                  ? "正在读取插件数据…"
                  : `正在打开${plugin.manifest.name}…`}
            </strong>
            {(loadError || slow) && (
              <p>{loadError || "加载时间较长，你可以继续等待或重新加载。"}</p>
            )}
            {(phase === "error" || slow) && (
              <button
                type="button"
                onClick={() => {
                  setPhase("starting");
                  setLoadError("");
                  setSlow(false);
                  setRuntimeGeneration((g) => g + 1);
                }}
              >
                重新加载插件
              </button>
            )}
          </div>
        </div>
      )}
      {document && (
        <iframe
          ref={ref}
          className={hidden ? "plugin-hidden" : "plugin-frame"}
          title={plugin.manifest.name + (runtimeOnly ? " tools runtime" : "")}
          sandbox="allow-scripts allow-forms allow-downloads"
          srcDoc={document}
          onLoad={() => {
            syncTheme();
            setLoaded(true);
          }}
        />
      )}
    </div>
  );
}
