import { t as translate, useLocale } from "../lib/i18n";
import { officialPluginMetadata } from "@lumo/i18n/official-plugins";
import { diagnostic } from "../lib/diagnostics";
import { useDesignFocus } from "../lib/design-focus";
import { usePluginResourceFocus, useSessionDeliveries } from "../lib/session-deliveries";
import { Channel } from "@tauri-apps/api/core";
import { syncPluginState } from "../lib/plugin-state-sync";
import { pluginDocument, pluginTheme } from "../lib/plugins/sandbox";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import type { Plugin } from "../lib/types";
import { PluginDispatcher } from "../lib/plugins/dispatcher";
import {
  NativePluginTransport,
  PreviewPluginTransport,
  type PluginMessage,
} from "../lib/plugins/transport";
import type { ToolJob } from "../lib/plugins/runtime-policy";
import { usePluginArtifact } from "../lib/plugin-artifact";
import { registerPluginOverlay } from "../lib/plugins/overlay";
import { recordFeatureUsage, recordPluginUsage } from "../lib/usage";
import { isPluginSurfaceOverlay, pluginSessionState } from "../lib/plugins/session-scope";
import { pluginCompatibilityIssue } from "../lib/plugin-permissions";
import { PluginUpdateButton } from "./PluginUpdateButton";
import type { MirrorViewport } from "./ToolSurface";
const overlaySelector =
  ".modal-shade, [data-editor-suggestions], [data-radix-popper-content-wrapper], [role=menu], [role=dialog], dialog[open], .lumo-message, .toast";
const layoutSelector = `${overlaySelector}, .resize-shield`;
const hiddenBounds = { x: 0, y: 0, width: 0, height: 0 };
const painted = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
export const PluginHost = memo(function PluginHost({
  plugin,
  hidden = false,
  visible = true,
  runtimeOnly = false,
  mirrored = false,
  mirrorViewport,
  toolWake = 0,
  sessionId,
}: {
  plugin: Plugin;
  hidden?: boolean;
  visible?: boolean;
  runtimeOnly?: boolean;
  mirrored?: boolean;
  mirrorViewport?: MirrorViewport;
  toolWake?: number;
  sessionId?: string;
}) {
  const { name } = officialPluginMetadata(useLocale(), plugin.id, plugin.manifest);
  const ref = useRef<HTMLIFrameElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const transport = useRef<NativePluginTransport | PreviewPluginTransport | null>(null);
  const receiveRef = useRef<(message: PluginMessage) => void>(() => {});
  const post = (message: PluginMessage) => transport.current?.send(message);
  const [loaded, setLoaded] = useState(false);
  const [runtimeGeneration, setRuntimeGeneration] = useState(0);
  const [phase, setPhase] = useState<"starting" | "data" | "ready" | "error">("starting");
  const [loadError, setLoadError] = useState("");
  const [slow, setSlow] = useState(false);
  const failed = phase === "error";
  const ready = phase === "ready";
  const wasOpen = useRef("");
  useEffect(() => {
    const open = ready && visible && !hidden && !runtimeOnly ? plugin.id : "";
    if (open && wasOpen.current !== open) {
      recordFeatureUsage("feature_plugin");
      recordPluginUsage(plugin.id, "opens");
    }
    wasOpen.current = open;
  }, [ready, visible, hidden, runtimeOnly, plugin.id]);
  // The viewport snapshot backend currently uses WKWebView on macOS.
  const pixelMirror = mirrored && desktop && /Mac/i.test(navigator.platform);
  const mirrorMode = useRef({ pixelMirror, viewport: mirrorViewport });
  mirrorMode.current = { pixelMirror, viewport: mirrorViewport };
  const mirrorReady = pixelMirror && loaded && visible && !hidden && ready;
  const mirrorFit = useRef<Promise<number | null> | null>(null);
  const { width: mirrorWidth, height: mirrorHeight, snapshotWidth } = mirrorViewport ?? {};
  useEffect(() => {
    if (phase === "ready" || phase === "error") return;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [phase, plugin.id, runtimeGeneration]);
  const activeJob = useRef<ToolJob | null>(null);
  const queuedJob = useRef(toolWake);
  queuedJob.current = toolWake;
  const runNextJob = useRef<() => void>(() => {});
  const completeJob = useRef<(job: ToolJob) => void>(() => {});
  const retriedFault = useRef(0);
  useEffect(() => {
    if (runtimeOnly && failed && toolWake > retriedFault.current) {
      retriedFault.current = toolWake;
      setRuntimeGeneration((g) => g + 1);
    }
  }, [runtimeOnly, toolWake, failed]);
  useEffect(() => {
    if (!runtimeOnly || !loaded || failed) return;
    let stopped = false;
    let claiming = false;
    let drain = false;
    let lastWake = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const claimNext = async () => {
      if (stopped || claiming || activeJob.current) return;
      if (!drain && queuedJob.current <= lastWake) return;
      drain = false;
      lastWake = Math.max(lastWake, queuedJob.current);
      claiming = true;
      try {
        const job = await call<ToolJob | null>("plugin_tool_runtime", {
          pluginId: plugin.id,
          action: "claim",
          args: {},
        });
        if (!job || stopped) return;
        activeJob.current = job;
        timeout = setTimeout(() => {
          stopped = true;
          activeJob.current = null;
          setLoaded(false);
          setRuntimeGeneration((g) => g + 1);
        }, 46_000);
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
            args: {
              ...job,
              error: translate("插件会话授权已撤销", "Session authorization for plugin revoked"),
            },
          });
          if (!stopped) completeJob.current(job);
          return;
        }
        if (!stopped && activeJob.current?.claim === job.claim)
          post({ event: "tools.request", detail: job });
      } catch {
        /* Queued work is checked again after a notification or fallback scan. */
      } finally {
        claiming = false;
        if (drain || queuedJob.current > lastWake) void claimNext();
      }
    };
    runNextJob.current = claimNext;
    completeJob.current = (job) => {
      if (activeJob.current?.claim !== job.claim) return;
      clearTimeout(timeout);
      activeJob.current = null;
      drain = true;
      void claimNext();
    };
    return () => {
      stopped = true;
      clearTimeout(timeout);
      runNextJob.current = () => {};
      completeJob.current = () => {};
    };
  }, [runtimeOnly, loaded, failed, plugin.id]);
  useEffect(() => {
    runNextJob.current();
  }, [toolWake, loaded, failed]);
  const syncVisibility = () =>
    post({ event: "surface.changed", detail: { visible: visible && !hidden } });
  useEffect(() => {
    if (loaded) syncVisibility();
  }, [visible, hidden, loaded]);
  useLayoutEffect(() => {
    const native = transport.current;
    if (!mirrorReady || !(native instanceof NativePluginTransport)) return;
    if (!mirrorWidth || !mirrorHeight || !snapshotWidth) {
      void native.layout(hiddenBounds, false, 1).catch(() => {});
      return;
    }
    // Let the parked page reflow to the card aspect ratio before capturing it.
    mirrorFit.current = native
      .parkMirror({ x: 0, y: 0, width: mirrorWidth, height: mirrorHeight })
      .then(
        async () => {
          await painted();
          return snapshotWidth;
        },
        () => null,
      );
    return () => {
      mirrorFit.current = null;
    };
  }, [mirrorReady, mirrorWidth, mirrorHeight, snapshotWidth]);
  useLayoutEffect(() => {
    if (!desktop || !loaded || !(transport.current instanceof NativePluginTransport)) return;
    const native = transport.current;
    if (mirrorReady) {
      let disposed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const capture = async () => {
        try {
          if (disposed || document.hidden) return;
          const fit = mirrorFit.current;
          const width = await fit;
          if (!width || disposed || fit !== mirrorFit.current) return;
          const source = await native.snapshot(true, width);
          if (!source || disposed || fit !== mirrorFit.current) return;
          const image = new Image();
          image.alt = "";
          image.draggable = false;
          image.src = source;
          await image.decode();
          if (!disposed && fit === mirrorFit.current) backdrop.current?.replaceChildren(image);
        } catch {
          /* Retain the last good frame on a transient capture error. */
        } finally {
          if (!disposed) timer = setTimeout(capture, 500);
        }
      };
      void capture();
      return () => {
        disposed = true;
        clearTimeout(timer);
        backdrop.current?.replaceChildren();
      };
    }
    if (!visible || hidden || failed || !ready) {
      const hide = () => void native.layout(hiddenBounds, false, 1).catch(() => {});
      if (hidden || failed || !ready) {
        hide();
        return;
      }
      // The incoming warm surface is presented in its layout effect first.
      // Retire the outgoing view at the next frame so the handoff has no
      // empty host between two asynchronous native visibility commands.
      const frame = requestAnimationFrame(hide);
      return () => cancelAnimationFrame(frame);
    }
    let scheduled = 0,
      signature = "",
      revision = 0,
      disposed = false,
      occluded = false;
    let snapshot: HTMLImageElement | undefined;
    let preparing: Promise<void> | undefined;
    const prepare = () => {
      if (snapshot) return Promise.resolve();
      const node = container.current;
      if (!node || (typeof node.checkVisibility === "function" && !node.checkVisibility()))
        return Promise.resolve();
      return (preparing ??= (async () => {
        const source = await native.snapshot().catch(() => null);
        if (!source || disposed) return;
        const image = new Image();
        image.alt = "";
        image.draggable = false;
        image.src = source;
        await image.decode();
        if (disposed) return;
        snapshot = image;
        backdrop.current?.replaceChildren(image);
      })()
        .catch(() => {})
        .finally(() => {
          preparing = undefined;
        }));
    };
    const unregister = registerPluginOverlay(async () => {
      const hadOverlay = !!document.querySelector(overlaySelector);
      await prepare();
      await painted();
      if (hadOverlay && !document.querySelector(overlaySelector)) return;
      if (!disposed) await native.layout(hiddenBounds, false, 1);
    });
    const measure = () => {
      scheduled = 0;
      const node = container.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      const dragging = !!document.querySelector(".resize-shield");
      const passthrough = dragging && /Mac/i.test(navigator.platform);
      const blocked =
        (dragging && !passthrough) ||
        [...document.querySelectorAll(overlaySelector)].some((overlay) => {
          if (!isPluginSurfaceOverlay(node, overlay)) return false;
          const box = overlay.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.height > 0 &&
            box.left < rect.right &&
            box.right > rect.left &&
            box.top < rect.bottom &&
            box.bottom > rect.top
          );
        });
      occluded = blocked;
      const shell = node.closest(".main-shell");
      const radius =
        shell && Math.abs(rect.top - shell.getBoundingClientRect().top) < 1
          ? parseFloat(getComputedStyle(shell).borderTopLeftRadius) || 0
          : 0;
      const layout = {
        bounds: {
          x: Math.max(0, rect.x),
          y: Math.max(0, rect.y),
          width: Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.x)),
          height: Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.y)),
        },
        visible:
          !blocked &&
          (typeof node.checkVisibility !== "function" || node.checkVisibility()) &&
          rect.width > 0 &&
          rect.height > 0,
        zoom: node.offsetWidth ? rect.width / node.offsetWidth : 1,
        radius,
        passthrough,
      };
      const next = JSON.stringify(layout);
      if (next === signature) return;
      signature = next;
      const current = ++revision;
      const stale = () => disposed || current !== revision;
      void (async () => {
        // Native webviews sit above the workbench DOM. Keep their actual pixels
        // under the portal before parking them, so a modal never exposes an
        // empty plugin page. The image stays in memory only for this overlay.
        if (blocked && !snapshot && rect.width > 0 && rect.height > 0) {
          await prepare();
          await painted();
        }
        if (stale()) {
          if (!occluded) {
            backdrop.current?.replaceChildren();
            snapshot = undefined;
          }
          return;
        }
        await native.layout(
          layout.bounds,
          layout.visible,
          layout.zoom,
          layout.radius,
          layout.passthrough,
        );
        if (stale()) return;
        if (!blocked && snapshot) {
          await painted();
          if (stale()) return;
          backdrop.current?.replaceChildren();
          snapshot = undefined;
        }
      })().catch((error) => {
        if (stale()) return;
        setPhase("error");
        setLoadError(errorText(error));
      });
    };
    const update = () => {
      if (scheduled) return;
      scheduled = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(update);
    if (container.current) resize.observe(container.current);
    // Streaming message text does not move this native surface. Only ancestor
    // layout changes and portal overlays require a layout/occlusion check.
    const mutation = new MutationObserver((records) => {
      const affectsOverlay = (node: Node) =>
        node instanceof Element &&
        (node.matches(layoutSelector) || !!node.querySelector(layoutSelector));
      if (
        records.some((record) =>
          record.type === "attributes"
            ? record.target instanceof Element &&
              (record.target.contains(container.current) || record.target.matches(layoutSelector))
            : [...record.addedNodes, ...record.removedNodes].some(affectsOverlay),
        )
      )
        update();
    });
    mutation.observe(window.document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "data-state", "hidden"],
    });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    // A warm page already has painted content. Present it during this commit
    // instead of first exposing the empty host for another animation frame.
    measure();
    return () => {
      disposed = true;
      unregister();
      backdrop.current?.replaceChildren();
      cancelAnimationFrame(scheduled);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [loaded, visible, hidden, failed, ready, mirrorReady]);
  const syncTheme = () => post(pluginTheme(window.document));
  const [frameDocument, setDocument] = useState("");
  useEffect(() => {
    setLoaded(false);
    setPhase("starting");
    setLoadError("");
    setSlow(false);
    const compatibilityIssue = pluginCompatibilityIssue(plugin.manifest);
    if (compatibilityIssue) {
      setPhase("error");
      setLoadError(compatibilityIssue);
      return;
    }
    const started = performance.now();
    let recordedReady = false,
      recordedRead = false;
    const token = crypto.randomUUID();
    activeJob.current = null;
    const makeDocument = (assets = plugin) =>
      pluginDocument(assets, token, runtimeOnly, window.document, desktop);
    const connection = desktop ? new NativePluginTransport() : new PreviewPluginTransport();
    transport.current = connection;
    if (container.current && connection instanceof NativePluginTransport)
      container.current.dataset.pluginInstance = connection.instance;
    if (!desktop) setDocument(makeDocument());
    let disposed = false;
    const dispatcher = new PluginDispatcher(plugin.id, runtimeOnly, {
      getState: () =>
        pluginSessionState(useHub.getState(), activeJob.current?.sessionId || sessionId),
      syncState: () => syncPluginState(useHub.getState()),
      call,
      activeJob: () => activeJob.current,
      completeJob: (job) => completeJob.current(job),
      createChannel: () => new Channel<Record<string, unknown>>(),
      postEvent: (event, detail) => connection.send({ event, detail }),
      emit: (event, detail) => window.dispatchEvent(new CustomEvent(event, { detail })),
      storage: {
        getItem: (key) => localStorage.getItem(key),
        removeItem: (key) => localStorage.removeItem(key),
      },
    });
    const handler = async (data: PluginMessage) => {
      if (disposed || !data || typeof data !== "object") return;
      if (data.event === "runtime.heartbeat") return;
      if (data.event === "runtime.status") {
        if (["data", "ready", "error"].includes(data.phase)) {
          if (data.phase === "ready" && !recordedReady) {
            recordedReady = true;
            diagnostic("native_ok", "plugin_ready", performance.now() - started);
          }
          setPhase(data.phase);
          if (data.phase === "error") {
            setLoadError(
              String(data.error || translate("插件执行失败", "Plugin execution failed")),
            );
            setLoaded(false);
            connection.dispose();
            dispatcher.dispose();
          }
        }
        return;
      }
      const { id, method, args } = data;
      if (!Number.isSafeInteger(id) || id < 1) return;
      try {
        const readStarted = performance.now();
        const result = await dispatcher.invoke(method, args);
        if (!recordedRead) {
          recordedRead = true;
          diagnostic("native_ok", "plugin_first_request", performance.now() - readStarted);
        }
        if (!disposed) connection.send({ id, result });
      } catch (error) {
        if (!disposed) connection.send({ id, error: errorText(error) });
      }
    };
    receiveRef.current = (message) => void handler(message);
    if (connection instanceof NativePluginTransport) {
      const assets = plugin.assetsDeferred
        ? call<Pick<Plugin, "script" | "panelHtml">>("plugin_surface_assets", {
            pluginId: plugin.id,
          })
        : Promise.resolve(plugin);
      void assets
        .then(async (loadedAssets) => {
          if (disposed) return;
          await connection.open(
            makeDocument({ ...plugin, ...loadedAssets }),
            (message) => void handler(message),
            (() => {
              const { pixelMirror, viewport } = mirrorMode.current;
              if (pixelMirror && viewport) {
                return { x: 0, y: 0, width: viewport.width, height: viewport.height };
              }
              const node = container.current;
              const rect = node?.getBoundingClientRect();
              return node && rect && rect.width > 0 && rect.height > 0
                ? {
                    x: rect.x,
                    y: rect.y,
                    width: pixelMirror ? node.offsetWidth : rect.width,
                    height: pixelMirror ? node.offsetHeight : rect.height,
                  }
                : { x: 0, y: 0, width: 1, height: 1 };
            })(),
          );
        })
        .then(() => {
          if (!disposed) {
            setLoaded(true);
            syncTheme();
            syncVisibility();
          }
        })
        .catch((error) => {
          if (!disposed) {
            setPhase("error");
            setLoadError(errorText(error));
            connection.dispose();
            dispatcher.dispose();
          }
        });
    }
    const unsubscribe = useHub.subscribe((nextState, previousState) => {
      const state = pluginSessionState(nextState, sessionId);
      const previous = pluginSessionState(previousState, sessionId);
      const activeChanged = state.activeSession !== previous.activeSession;
      if (
        state.resources !== previous.resources &&
        plugin.manifest.permissions.includes("knowledge.read")
      ) {
        connection.send({ event: "knowledge.changed" });
      }
      const sessionsChanged = state.sessions !== previous.sessions;
      const workspacesChanged = state.workspaces !== previous.workspaces;
      const workspaceChanged = state.activeWorkspace !== previous.activeWorkspace;
      const pageChanged = state.page !== previous.page;
      const rolesChanged = state.roles !== previous.roles;
      if (
        !activeChanged &&
        !sessionsChanged &&
        !workspacesChanged &&
        !workspaceChanged &&
        !pageChanged &&
        !rolesChanged
      )
        return;
      const activeSession = state.sessions.find((s) => s.id === state.activeSession);
      const previousSession =
        activeChanged || sessionsChanged
          ? previous.sessions.find((s) => s.id === previous.activeSession)
          : activeSession;
      if (
        plugin.manifest.permissions.includes("session.read") &&
        (activeChanged || activeSession !== previousSession || rolesChanged)
      ) {
        connection.send({ event: "collaboration.changed" });
      }
      const projectId = activeSession ? activeSession.workspaceId : state.activeWorkspace;
      const previousProjectId = previousSession
        ? previousSession.workspaceId
        : previous.activeWorkspace;
      let scopeChanged = activeChanged || projectId !== previousProjectId;
      if (!scopeChanged) {
        const directoryChanged = activeSession?.directory !== previousSession?.directory;
        if (directoryChanged || workspacesChanged) {
          const workspacePath = state.workspaces.find((w) => w.id === projectId)?.path;
          const previousWorkspacePath = workspacesChanged
            ? previous.workspaces.find((w) => w.id === previousProjectId)?.path
            : workspacePath;
          scopeChanged =
            (workspacePath ?? activeSession?.directory) !==
            (previousWorkspacePath ?? previousSession?.directory);
        }
      }
      if (scopeChanged || workspaceChanged || workspacesChanged || pageChanged)
        connection.send({ event: "context.changed", detail: { scopeChanged } });
    });
    const unsubscribeDesignFocus = useDesignFocus.subscribe((request) => {
      if (!runtimeOnly && request.pluginId === plugin.id)
        connection.send({ event: "designReference.changed" });
    });
    const unsubscribeArtifact = usePluginArtifact.subscribe((request) => {
      if (!runtimeOnly && request.pluginId === plugin.id)
        connection.send({ event: "artifact.changed" });
    });
    const unsubscribeResource = usePluginResourceFocus.subscribe((request) => {
      if (!runtimeOnly && request.pluginId === plugin.id)
        connection.send({ event: "resource.changed" });
    });
    const unsubscribeDeliveries = useSessionDeliveries.subscribe(() => {
      if (!runtimeOnly && plugin.manifest.permissions.includes("session.read"))
        connection.send({ event: "collaboration.changed" });
    });
    const collaborationDeviceChanged = () => {
      if (!runtimeOnly && plugin.manifest.permissions.includes("session.read"))
        connection.send({ event: "collaboration.changed" });
    };
    const deviceSubscriptions: (() => void)[] = [];
    void import("../lib/devices").then(({ devices, deviceCoordinator }) => {
      if (disposed) return;
      deviceSubscriptions.push(
        devices.subscribe(collaborationDeviceChanged),
        deviceCoordinator.subscribe(collaborationDeviceChanged),
      );
    });
    const requirementsChanged = () => connection.send({ event: "requirements.changed" });
    window.addEventListener("lumo:requirements-change", requirementsChanged);
    window.addEventListener("lumo:theme-change", syncTheme);
    window.addEventListener("lumo:language-change", syncTheme);
    return () => {
      disposed = true;
      connection.dispose();
      if (transport.current === connection) transport.current = null;
      dispatcher.dispose();
      unsubscribe();
      unsubscribeArtifact();
      unsubscribeResource();
      unsubscribeDeliveries();
      deviceSubscriptions.forEach((off) => off());
      unsubscribeDesignFocus();
      window.removeEventListener("lumo:requirements-change", requirementsChanged);
      window.removeEventListener("lumo:theme-change", syncTheme);
      window.removeEventListener("lumo:language-change", syncTheme);
    };
  }, [
    plugin.id,
    plugin.script,
    plugin.panelHtml,
    plugin.assetsDeferred,
    plugin.manifest.version,
    plugin.settings?.allowBackgroundProcess,
    plugin.enabled,
    runtimeOnly,
    runtimeGeneration,
    sessionId,
  ]);
  // Mount the frame with its complete document. Navigating an initial empty
  // srcdoc can race with its replacement and leave some engines on a blank page.
  // Forms need local submit events; CSP form-action 'none' blocks navigation.
  const waiting = phase !== "ready";
  const upgradeRequired = !!plugin.manifest.contributes?.agentTools;
  return (
    <div
      ref={container}
      className={hidden ? "plugin-hidden" : "plugin-runtime-container"}
      aria-busy={waiting && phase !== "error"}
    >
      {desktop && <div ref={backdrop} className="plugin-native-backdrop" aria-hidden="true" />}
      {waiting && !hidden && (
        <div
          className="plugin-runtime-loading"
          role={phase === "error" ? "alert" : "status"}
          aria-label={failed ? undefined : translate("正在加载插件", "Loading plugin")}
        >
          <div className="plugin-runtime-status">
            {phase !== "error" && (
              <LoaderCircle size={24} className="plugin-runtime-spinner" aria-hidden="true" />
            )}
            <strong>
              {phase === "error"
                ? translate("{0}未能打开", "{0} failed to open", name)
                : phase === "data"
                  ? translate("正在读取插件数据…", "Reading plugin data…")
                  : translate("正在打开{0}…", "Opening {0}…", name)}
            </strong>
            {failed && upgradeRequired ? (
              <div className="plugin-runtime-update">
                <p>{loadError}</p>
                <PluginUpdateButton pluginId={plugin.id} />
              </div>
            ) : (
              (loadError || slow) && (
                <p>
                  {loadError ||
                    translate(
                      "加载时间较长，你可以继续等待或重新加载。",
                      "Loading time is longer and you can continue to wait or reload.",
                    )}
                </p>
              )
            )}
            {!upgradeRequired && (failed || slow) && (
              <button
                type="button"
                onClick={() => {
                  setPhase("starting");
                  setLoadError("");
                  setSlow(false);
                  setRuntimeGeneration((g) => g + 1);
                }}
              >
                {translate("重新加载插件", "Reload Plugins")}
              </button>
            )}
          </div>
        </div>
      )}
      {!desktop && frameDocument && (
        <iframe
          ref={ref}
          className={hidden ? "plugin-hidden" : "plugin-frame"}
          title={runtimeOnly ? translate("{0} 工具运行时", "{0} tool runtime", name) : name}
          sandbox="allow-scripts allow-forms allow-downloads"
          srcDoc={frameDocument}
          onLoad={() => {
            if (transport.current instanceof PreviewPluginTransport && ref.current)
              transport.current.connect(ref.current, (message) => receiveRef.current(message));
            syncTheme();
            setLoaded(true);
          }}
        />
      )}
    </div>
  );
});
