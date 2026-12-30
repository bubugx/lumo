import { t as translate } from "../lib/i18n";
import { Button, MessageFeedback } from "@lumo/ui";
import { listen } from "@tauri-apps/api/event";
import { Check, LoaderCircle, Blocks } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { call, errorText } from "../lib/bridge";
import {
  editorAction,
  canApplyExtensionState,
  extensionEditorFile,
  extensionPreparationMessage,
  extensionPreparationStages,
  registerExtensionHost,
  type ExtensionDownload,
  type ExtensionEditorState,
  type ExtensionPanel,
  type CodeEditorLocation,
} from "../lib/editor-extensions";
import { useHub } from "../lib/store";
import { useToolDock, type ToolTab } from "../lib/tool-dock";
import { addFileReference } from "./FileReferenceMenu";
import "../editor-extensions.less";

const hidden = { x: 0, y: 0, width: 0, height: 0 };
type PanelFrame = {
  source: string;
  container: HTMLElement;
  x: number;
  y: number;
  width: number;
  height: number;
  terminal?: TerminalInset;
};
type TerminalInset = { height: number; sidebar: number };
type Dock = {
  side: "left" | "right";
  width: number;
  visible: boolean;
  inlineSidebar?: boolean;
  editor?: boolean;
  terminal?: "left" | "right" | "bottom";
  terminalHeight: number;
};
const terminalClip = (inset?: TerminalInset) =>
  inset
    ? `polygon(0 0, 100% 0, 100% 100%, calc(100% - ${inset.sidebar}px) 100%, calc(100% - ${inset.sidebar}px) calc(100% - ${inset.height}px), 0 calc(100% - ${inset.height}px))`
    : undefined;
const overlays =
  ".resize-shield, .modal-shade, .workspace-git-picker-overlay, [data-editor-suggestions], [role=dialog], dialog[open], [data-radix-popper-content-wrapper], .file-layout-customizer, .extension-editor-notice, .lumo-message, .toast";
type Region = { x: number; y: number; width: number; height: number };
function subtractRegion(region: Region, overlay: Region): Region[] {
  const left = Math.max(region.x, overlay.x),
    top = Math.max(region.y, overlay.y);
  const right = Math.min(region.x + region.width, overlay.x + overlay.width),
    bottom = Math.min(region.y + region.height, overlay.y + overlay.height);
  if (right <= left || bottom <= top) return [region];
  return [
    { x: region.x, y: region.y, width: region.width, height: top - region.y },
    { x: region.x, y: bottom, width: region.width, height: region.y + region.height - bottom },
    { x: region.x, y: top, width: left - region.x, height: bottom - top },
    { x: right, y: top, width: region.x + region.width - right, height: bottom - top },
  ].filter((region) => region.width > 0 && region.height > 0);
}

const handoffOverlayOpen = () =>
  [
    ...document.querySelectorAll(
      "[role=menu], [role=listbox], [role=dialog], dialog[open], .file-layout-customizer",
    ),
  ].some((node) => {
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  });

export function ExtensionWorkbench({
  cwd,
  tab,
  visible,
  active,
  shown,
  allowActivation,
  warmGitLens,
  getLocation,
  onStateChange,
  onPrepared,
  toolbar,
  panel,
  onPanelChange,
  onPanelLayout,
  sidebarWidth,
  onSidebarWidth,
  trackSidebar,
  terminal,
  dock,
  documentKey,
  onFallback,
}: {
  cwd: string;
  tab: ToolTab;
  visible: boolean;
  active: boolean;
  shown: boolean;
  allowActivation: boolean;
  warmGitLens: boolean;
  getLocation: (path: string) => CodeEditorLocation | undefined;
  onStateChange: (state: ExtensionEditorState) => void;
  onPrepared: (connection: { id: string; document: string } | undefined) => void;
  toolbar: ReactNode;
  panel?: ExtensionPanel;
  onPanelChange: (panel: ExtensionPanel | undefined) => void;
  onPanelLayout: (panel: ExtensionPanel | undefined, pending: boolean) => void;
  sidebarWidth: number;
  onSidebarWidth: (width: number) => void;
  trackSidebar: boolean;
  terminal?: TerminalInset;
  dock?: Dock;
  documentKey: string;
  onFallback: () => void;
}) {
  const file = tab.files?.find(
    (file) =>
      file.id === tab.activeFileId &&
      !file.gitDiff &&
      file.view !== "preview" &&
      extensionEditorFile(file.path, file.diff),
  );
  const host = useRef<HTMLDivElement>(null);
  const mirror = useRef<HTMLImageElement>(null);
  const [generation, setGeneration] = useState(0);
  const instance = useRef(crypto.randomUUID());
  const requestId = `${instance.current}-${generation}`;
  const [attachedId, setAttachedId] = useState<string>();
  const id = attachedId || requestId;
  const closeOnUnmount = useRef(false);
  const shutdown = useRef<Promise<unknown>>(Promise.resolve());
  const [phase, setPhase] = useState<ExtensionEditorState["phase"]>("starting");
  const [download, setDownload] = useState<ExtensionDownload>();
  const [stage, setStage] = useState<ExtensionEditorState["stage"]>();
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [nativeDirty, setNativeDirty] = useState<string[]>([]);
  const hasDirty = nativeDirty.length > 0;
  const [showLoading, setShowLoading] = useState(false);
  const [handoffObstructed, setHandoffObstructed] = useState(false);
  const current = useRef({
    tab,
    visible,
    active,
    file,
    shown,
    allowActivation,
    sidebarWidth,
    terminal,
    dock,
  });
  const acceptActive = useRef(false);
  const warmedGitLensHost = useRef<string>(undefined);
  current.current = {
    tab,
    visible,
    active,
    file,
    shown,
    allowActivation,
    sidebarWidth,
    terminal,
    dock,
  };
  const pendingFocus = useRef(false);
  const appliedPanel = useRef<ExtensionPanel>(undefined);
  const applyingPanel = useRef(false);
  const sawPanel = useRef(false);
  const pendingOpen = useRef(0);
  const navigation = useRef(Promise.resolve());
  const lastCommand = useRef(0);
  const applyState = useRef<(state: ExtensionEditorState) => void>(() => {});
  const startupSynced = useRef(false);
  const preparedDocument = useRef<string>(undefined);
  const [panelFrame, setPanelFrame] = useState<PanelFrame>();
  const frozenFrame = useRef<PanelFrame>(undefined);
  const transitioning = useRef(false);
  const frameReady = useRef(false);
  const syncLayout = useRef<() => Promise<void>>(async () => {});
  const lastViewport = useRef(hidden);
  const presenting = useRef(false);
  const notify = (error: unknown) => useHub.getState().notify(errorText(error));
  const restart = () => {
    closeOnUnmount.current = true;
    setAttachedId(undefined);
    setGeneration((value) => value + 1);
  };
  useEffect(() => {
    onStateChange({ id, phase, stage, message: error, dirty: nativeDirty, download, elapsed });
  }, [id, phase, stage, error, nativeDirty, download, elapsed, onStateChange]);

  useEffect(() => {
    if (phase !== "starting") {
      setShowLoading(false);
      return;
    }
    const timer = setTimeout(() => setShowLoading(true), 250);
    return () => clearTimeout(timer);
  }, [phase, requestId]);

  useEffect(() => {
    if (phase === "paused" && visible && active) restart();
  }, [phase, visible, active]);

  useEffect(() => {
    let disposed = false,
      aborted = false,
      polling = false,
      closeWhenDisposed = false;
    let startupDeadline = Date.now() + 120_000;
    const startedAt = Date.now();
    let appliedPhase: ExtensionEditorState["phase"] = "starting";
    let ownedId = requestId;
    let unregister = registerExtensionHost(tab.id, ownedId);
    closeOnUnmount.current = false;
    acceptActive.current = false;
    startupSynced.current = false;
    preparedDocument.current = undefined;
    appliedPanel.current = undefined;
    sawPanel.current = false;
    applyingPanel.current = false;
    lastCommand.current = 0;
    const unlisten: (() => void)[] = [];
    onPrepared(undefined);
    setPhase("starting");
    setError("");
    setStage("prepare");
    setDownload(undefined);
    setElapsed(0);
    const apply = (state: ExtensionEditorState) => {
      if (disposed || aborted || state.id !== ownedId) return;
      if (!canApplyExtensionState(appliedPhase, state.phase)) return;
      const staleCommand = state.command != null && state.command < lastCommand.current;
      if (staleCommand && state.phase === "ready") return;
      if (state.command != null) lastCommand.current = Math.max(lastCommand.current, state.command);
      appliedPhase = state.phase;
      setPhase(state.phase);
      if (state.manager || state.search) sawPanel.current = true;
      else if (sawPanel.current && !applyingPanel.current && !pendingOpen.current) {
        sawPanel.current = false;
        onPanelChange(undefined);
      }
      if (state.stage) {
        setStage(state.stage);
        if (state.stage !== "prepare" && !startupDeadline) startupDeadline = Date.now() + 120_000;
      }
      if (state.message) setError(state.message);
      else if (state.phase === "ready") setError("");
      if (!state.dirty) return;
      const dirty = new Set(state.dirty);
      setNativeDirty((previous) =>
        previous.join("\0") === state.dirty!.join("\0") ? previous : state.dirty!,
      );
      if (!current.current.shown) return;
      const dock = useToolDock.getState();
      const viewer = dock.tabs.find((item) => item.id === current.current.tab.id);
      let saved = false;
      for (const file of viewer?.files || []) {
        if (file.gitDiff) continue;
        if (file.dirty && !dirty.has(file.path)) saved = true;
        if (!!file.dirty !== dirty.has(file.path))
          dock.markFileDirty(current.current.tab.id, file.id, dirty.has(file.path));
      }
      if (saved)
        window.dispatchEvent(
          new CustomEvent("lumo:files-changed", {
            detail: { cwd, sessionId: current.current.tab.sessionId },
          }),
        );
      if (
        state.phase === "ready" &&
        state.active &&
        !pendingOpen.current &&
        acceptActive.current &&
        current.current.active &&
        !viewer?.files?.find((file) => file.id === viewer.activeFileId)?.gitDiff &&
        state.active !==
          current.current.tab.files?.find((file) => file.id === current.current.tab.activeFileId)
            ?.path
      ) {
        dock.openFile(
          { cwd, sessionId: current.current.tab.sessionId, path: state.active },
          current.current.visible,
        );
      }
    };
    applyState.current = apply;
    const timer = setInterval(() => {
      if (disposed || aborted) return;
      setElapsed(Math.floor((Date.now() - startedAt) / 1000));
      if (startupDeadline && Date.now() >= startupDeadline) {
        aborted = true;
        appliedPhase = "stopped";
        clearInterval(timer);
        setPhase("stopped");
        setError(
          translate(
            "启动编辑器超时，请重试；已经下载的环境会直接复用",
            "Start editor timeout, please try again; downloaded environment will be directly reused",
          ),
        );
        void call("editor_extensions_close", { id: ownedId }).catch(() => {});
        return;
      }
      if (polling) return;
      polling = true;
      void call<{ state?: ExtensionEditorState }>("editor_extensions_status", {
        id: ownedId,
      })
        .then((result) => {
          if (result.state) apply({ ...result.state, id: ownedId });
        })
        .catch(() => {})
        .finally(() => {
          polling = false;
        });
    }, 1000);
    void (async () => {
      try {
        for (const listener of await Promise.all([
          listen<ExtensionDownload>("editor-extensions-progress", (event) => {
            if (disposed || aborted) return;
            setDownload(event.payload);
            startupDeadline = event.payload.phase === "ready" ? Date.now() + 120_000 : 0;
          }),
          listen<ExtensionEditorState>("editor-extensions-state", (event) => apply(event.payload)),
          listen<{ id: string; path: string; selection: string }>(
            "editor-extensions-reference",
            (event) => {
              if (disposed || event.payload.id !== ownedId) return;
              const sessionId = current.current.tab.sessionId;
              if (!sessionId) {
                notify(translate("请先选择会话", "Please select a session first."));
                return;
              }
              void addFileReference(
                { sessionId, cwd, path: event.payload.path },
                event.payload.selection,
              ).catch(notify);
            },
          ),
        ])) {
          if (disposed) listener();
          else unlisten.push(listener);
        }
        if (disposed) return;
        await shutdown.current;
        if (disposed) return;
        const result = await call<{ id: string; state?: ExtensionEditorState }>(
          "editor_extensions_open",
          {
            id: requestId,
            cwd,
            sessionId: tab.sessionId,
          },
        );
        if (result.id !== ownedId) {
          unregister();
          ownedId = result.id;
          if (!disposed && !aborted) {
            unregister = registerExtensionHost(tab.id, ownedId);
            setAttachedId(ownedId);
          }
        }
        if (disposed || aborted)
          await call(
            closeWhenDisposed || aborted ? "editor_extensions_close" : "editor_extensions_detach",
            { id: ownedId },
          );
        else if (result.state) apply({ ...result.state, id: ownedId });
      } catch (reason) {
        if (!disposed && !aborted) {
          appliedPhase = "stopped";
          setError(errorText(reason));
          setPhase("stopped");
        }
      } finally {
        clearInterval(timer);
      }
    })();
    return () => {
      disposed = true;
      closeWhenDisposed = closeOnUnmount.current;
      clearInterval(timer);
      unregister();
      unlisten.forEach((off) => off());
      shutdown.current = call(
        closeOnUnmount.current ? "editor_extensions_close" : "editor_extensions_detach",
        { id: ownedId },
      ).catch(() => {});
    };
  }, [requestId, cwd, tab.sessionId]);

  useEffect(() => {
    if (phase !== "ready" || !active || (!shown && !allowActivation)) return;
    if (!shown && handoffOverlayOpen()) {
      setHandoffObstructed(true);
      return;
    }
    if (!shown && handoffObstructed) return;
    let valid = true;
    const execute = async <T = Record<string, unknown>,>(
      action: string,
      args: Record<string, unknown> = {},
    ) => {
      const result = await editorAction<T & { command?: number }>(id, action, args);
      if (valid && result.command != null)
        lastCommand.current = Math.max(lastCommand.current, result.command);
      return result;
    };
    pendingOpen.current++;
    acceptActive.current = false;
    navigation.current = navigation.current
      .then(async () => {
        if (!valid) return;
        if (!startupSynced.current) {
          const restored = await execute<{ dirty: string[] }>("clear", {
            paths: (tab.files || []).filter((file) => !file.gitDiff).map((file) => file.path),
          });
          for (const path of restored.dirty || []) {
            const dock = useToolDock.getState();
            if (
              !dock.tabs
                .find((viewer) => viewer.id === tab.id)
                ?.files?.some((file) => !file.gitDiff && file.path === path)
            )
              dock.openFile({ cwd, sessionId: tab.sessionId, path }, false);
          }
          startupSynced.current = true;
        }
        if (!valid) return;
        const location = !current.current.shown && file?.path ? getLocation(file.path) : undefined;
        const document = JSON.stringify([documentKey, file?.reveal?.id]);
        if (preparedDocument.current !== document) {
          // An opening request can change the native document even after selection cancels it.
          preparedDocument.current = undefined;
          if (file?.path)
            await execute("open", {
              path: file.path,
              line: file.reveal?.line,
              ...(!current.current.shown ? { location, refresh: true } : {}),
            });
          else if (panel && tab.activeFileId) {
            const requested = tab.files?.find(
              (file) => file.id === tab.activeFileId && !file.gitDiff,
            );
            if (requested?.diff) {
              const checkpoint =
                requested.diffRunId && tab.sessionId
                  ? await call<{ before?: string; after?: string }>("task_checkpoint_file", {
                      sessionId: tab.sessionId,
                      runId: requested.diffRunId,
                      path: requested.path,
                    })
                  : undefined;
              const original =
                checkpoint?.before ??
                (await call<string | null>("git_file_original", { cwd, path: requested.path }));
              if (!valid) return;
              await execute("open", {
                path: requested.path,
                original: original ?? "",
                ...(checkpoint ? { modified: checkpoint.after ?? "" } : {}),
              });
            } else if (
              requested &&
              /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg|md|markdown)$/i.test(requested.path)
            ) {
              await execute("preview", { path: requested.path });
            }
          } else if (panel && !dock?.inlineSidebar && !current.current.shown) {
            const restored = await execute<{ active?: string }>("clear");
            if (restored.active)
              useToolDock
                .getState()
                .openFile({ cwd, sessionId: tab.sessionId, path: restored.active }, false);
          }
        }
        if (!valid || (!current.current.shown && !current.current.allowActivation)) return;
        const switchingSidebar = !!panel && !!appliedPanel.current && !frozenFrame.current;
        if (dock) {
          if (panel !== appliedPanel.current) {
            if (
              appliedPanel.current &&
              appliedPanel.current !== "gitlens" &&
              current.current.shown &&
              !dock.inlineSidebar
            ) {
              const width = await call<number | null>("editor_extensions_sidebar", { id });
              if (!valid) return;
              if (width) flushSync(() => onSidebarWidth(width));
            }
            applyingPanel.current = true;
            try {
              await execute(panel || "editor", !panel && file?.path ? { path: file.path } : {});
              appliedPanel.current = panel;
            } finally {
              applyingPanel.current = false;
            }
          }
          flushSync(() => onPanelLayout(panel, false));
        } else if (panel !== appliedPanel.current || frozenFrame.current) {
          let targetWidth = current.current.sidebarWidth;
          if (
            !frozenFrame.current &&
            !switchingSidebar &&
            current.current.shown &&
            current.current.visible &&
            host.current
          ) {
            const bounds = host.current.getBoundingClientRect();
            const container = host.current.closest<HTMLElement>(".workspace-file-body");
            const source = await call<string | null>("editor_extensions_snapshot", {
              id,
              // WebKit applies the screen scale to this logical width itself.
              width: Math.min(2000, bounds.width),
            }).catch(() => null);
            if (!valid) return;
            if (source && container && bounds.width && bounds.height) {
              const body = container.getBoundingClientRect();
              const scaleX = body.width / container.clientWidth || 1;
              const scaleY = body.height / container.clientHeight || 1;
              frozenFrame.current = {
                source,
                container,
                x: (bounds.x - body.x) / scaleX,
                y: (bounds.y - body.y) / scaleY,
                width: bounds.width / scaleX,
                height: bounds.height / scaleY,
                terminal: current.current.terminal,
              };
              frameReady.current = false;
              // Decode before parking the native surface so its previous pixels stay visible.
              const image = new Image();
              image.src = source;
              const decoded = await image.decode().then(
                () => true,
                () => false,
              );
              if (!valid) return;
              if (!decoded) frozenFrame.current = undefined;
            }
          }
          if (appliedPanel.current) {
            const width = await call<number | null>("editor_extensions_sidebar", { id });
            if (!valid) return;
            if (width) {
              targetWidth = width;
              flushSync(() => onSidebarWidth(width));
            }
          }
          if (frozenFrame.current) {
            transitioning.current = true;
            flushSync(() => {
              setPanelFrame(frozenFrame.current);
              onPanelLayout(panel, true);
            });
            if (!frameReady.current) {
              await new Promise<void>((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
              );
              if (!valid) return;
              frameReady.current = true;
            }
            await syncLayout.current();
            if (!valid) return;
          }
          if (panel !== appliedPanel.current) {
            applyingPanel.current = true;
            try {
              await execute(panel || "editor", !panel && file?.path ? { path: file.path } : {});
              appliedPanel.current = panel;
            } finally {
              applyingPanel.current = false;
            }
          }
          if (panel) {
            const width = await call<number | null>("editor_extensions_sidebar", {
              id,
              width: targetWidth,
            });
            if (!valid) return;
            if (width) flushSync(() => onSidebarWidth(width));
          }
        }
        if (!valid) return;
        acceptActive.current = !!(file || panel);
        pendingFocus.current = !!location?.focused;
        preparedDocument.current = file || panel ? document : undefined;
        const hadFrame = !!frozenFrame.current;
        transitioning.current = false;
        if (dock && !current.current.shown) {
          presenting.current = true;
          try {
            await syncLayout.current();
          } finally {
            presenting.current = false;
          }
          if (!valid) return;
        }
        if (frozenFrame.current && (file || panel)) await syncLayout.current();
        if (!valid) {
          transitioning.current = !!frozenFrame.current;
          return;
        }
        flushSync(() => {
          frozenFrame.current = undefined;
          setPanelFrame(undefined);
          onPanelLayout(panel, false);
        });
        flushSync(() => onPrepared({ id, document: documentKey }));
        if (!hadFrame && current.current.shown) void syncLayout.current().catch(() => {});
      })
      .catch((reason) => {
        if (valid) {
          transitioning.current = false;
          frozenFrame.current = undefined;
          flushSync(() => {
            setPanelFrame(undefined);
            onPanelLayout(appliedPanel.current, false);
          });
          void syncLayout.current().catch(() => {});
          setError(errorText(reason));
        }
      })
      .finally(() => {
        pendingOpen.current--;
        if (valid && !pendingOpen.current && acceptActive.current)
          // A native jump can arrive before its opening command has acknowledged completion.
          void call<{ state?: ExtensionEditorState }>("editor_extensions_status", { id })
            .then(({ state }) => {
              if (valid && state) applyState.current({ ...state, id });
            })
            .catch(() => {});
      });
    return () => {
      valid = false;
      if (frozenFrame.current && !transitioning.current) {
        transitioning.current = true;
        void syncLayout.current().catch(() => {});
      }
    };
  }, [
    id,
    phase,
    active,
    file?.path,
    file?.reveal,
    panel,
    documentKey,
    allowActivation,
    getLocation,
    onPrepared,
    onPanelLayout,
    onSidebarWidth,
    handoffObstructed,
  ]);

  useEffect(() => {
    if (!warmGitLens || panel || phase !== "ready" || warmedGitLensHost.current === id) return;
    let valid = true;
    navigation.current = navigation.current
      .then(async () => {
        if (!valid || appliedPanel.current) return;
        warmedGitLensHost.current = id;
        await editorAction(id, "gitlens", { prepare: true });
      })
      .catch(() => {
        // The explicit open can retry and report any error in the panel.
      });
    return () => {
      valid = false;
    };
  }, [id, phase, warmGitLens, panel]);

  useEffect(() => {
    if (phase === "ready" || !frozenFrame.current) return;
    transitioning.current = false;
    frozenFrame.current = undefined;
    setPanelFrame(undefined);
    onPanelLayout(appliedPanel.current, false);
  }, [id, phase, onPanelLayout]);

  useEffect(() => {
    if (!trackSidebar || !panel || !shown || !visible || phase !== "ready") return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const measure = async () => {
      try {
        if (!pendingOpen.current && !document.hidden) {
          const width = await call<number | null>("editor_extensions_sidebar", { id });
          if (!disposed && width) onSidebarWidth(width);
        }
      } catch {
        // Keep the last measured width while the isolated editor is recovering.
      }
      if (!disposed) timer = setTimeout(measure, 500);
    };
    void measure();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [id, panel, shown, visible, phase, trackSidebar, onSidebarWidth]);

  useEffect(() => {
    if (!shown || phase !== "ready") return;
    // Apply recovered native drafts only after the basic editor has handed over ownership.
    void call<{ state?: ExtensionEditorState }>("editor_extensions_status", { id })
      .then((result) => {
        if (!result.state?.dirty || !current.current.shown) return;
        const dirty = new Set(result.state.dirty);
        const dock = useToolDock.getState();
        for (const file of current.current.tab.files || []) {
          if (!file.gitDiff)
            dock.markFileDirty(current.current.tab.id, file.id, dirty.has(file.path));
        }
      })
      .catch(() => {});
  }, [shown, id, phase]);

  useEffect(() => {
    if (phase !== "ready") return;
    const update = () =>
      void editorAction(id, "theme", {
        dark: document.documentElement.dataset.theme === "dark",
      }).catch(() => {});
    update();
    window.addEventListener("lumo:theme-change", update);
    return () => window.removeEventListener("lumo:theme-change", update);
  }, [id, phase]);

  useLayoutEffect(() => {
    const node = host.current;
    if (!node || phase === "starting" || phase === "stopped" || phase === "paused") return;
    let frame = 0,
      disposed = false,
      last = "",
      revision = 0,
      captureTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingLayout = Promise.resolve();
    let capturing: Promise<void> | undefined;
    let needsMirror = false;
    let mirrored = false;
    const capture = (): Promise<void> => {
      if (capturing) return capturing;
      if (disposed || !needsMirror || document.hidden) return Promise.resolve();
      capturing = (async () => {
        try {
          const source = await call<string | null>("editor_extensions_snapshot", {
            id,
            width: node.closest(".tool-scaled-mirror")
              ? 640
              : Math.min(2000, node.getBoundingClientRect().width),
          });
          if (source && !disposed && needsMirror && mirror.current) {
            const image = new Image();
            image.src = source;
            await image.decode();
            if (!disposed && needsMirror && mirror.current) {
              mirror.current.src = source;
              await mirror.current.decode();
            }
          }
        } catch {
          /* Keep the last frame while the editor is recovering. */
        } finally {
          capturing = undefined;
          if (!disposed && needsMirror) captureTimer = setTimeout(capture, 600);
        }
      })();
      return capturing;
    };
    const layout = async () => {
      if (disposed) return;
      const { shown, visible, active, dock } = current.current;
      setHandoffObstructed(!shown && handoffOverlayOpen());
      const minimized = !!node.closest(".tool-scaled-mirror");
      const body = node.closest<HTMLElement>(".workspace-file-body");
      const bodyRect = body?.getBoundingClientRect();
      const rect = dock && bodyRect ? bodyRect : node.getBoundingClientRect();
      const relative = (target: Element) => {
        const box = target.getBoundingClientRect();
        return { x: box.x - rect.x, y: box.y - rect.y, width: box.width, height: box.height };
      };
      const editor = body?.querySelector(".workspace-viewer");
      const sidebar = body?.querySelector(
        dock?.inlineSidebar
          ? ".workspace-git-lens-surface:not([hidden])"
          : ".workspace-file-sidebar",
      );
      const sidebarRegion = dock?.visible && sidebar ? relative(sidebar) : undefined;
      const baseRegions =
        dock &&
        [
          ...(editor && dock.editor !== false ? [relative(editor)] : []),
          ...(sidebarRegion ? [sidebarRegion] : []),
        ].filter((region) => region.width > 0 && region.height > 0);
      const separators = body?.querySelectorAll(
        ":scope > .resize-handle, .workspace-inline-terminal > .resize-handle",
      );
      const contentRegions =
        baseRegions &&
        [...(separators || [])].reduce(
          (regions, handle) =>
            regions.flatMap((region) => subtractRegion(region, relative(handle))),
          baseRegions,
        );
      const covering = [...document.querySelectorAll(overlays)].filter((overlay) => {
        const box = overlay.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          box.left < rect.right &&
          box.right > rect.left &&
          box.top < rect.bottom &&
          box.bottom > rect.top &&
          (!baseRegions ||
            baseRegions.some(
              (region) =>
                box.left < rect.x + region.x + region.width &&
                box.right > rect.x + region.x &&
                box.top < rect.y + region.y + region.height &&
                box.bottom > rect.y + region.y,
            ))
        );
      });
      const passthrough = !!dock && covering.some((overlay) => overlay.matches(".resize-shield"));
      const painting = passthrough
        ? covering.filter((overlay) => !overlay.matches(".resize-shield"))
        : covering;
      const occluded = painting.some(
        (overlay) =>
          !dock ||
          overlay.matches(
            ".resize-shield, .modal-shade, .workspace-git-picker-overlay, [role=dialog], dialog[open], .file-layout-customizer",
          ),
      );
      const show =
        phase === "ready" &&
        visible &&
        active &&
        (shown || presenting.current) &&
        !document.hidden &&
        (baseRegions === undefined || baseRegions.length > 0) &&
        rect.width > 0 &&
        rect.height > 0;
      needsMirror = show && (minimized || occluded);
      const frozen = transitioning.current && !!frozenFrame.current;
      if (frozen && !frameReady.current) return;
      const mirrorNative = show && (needsMirror || frozen);
      if (needsMirror) node.setAttribute("data-mirrored", "");
      if (show && !minimized)
        lastViewport.current = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      // Parking must not resize the workbench to the generic hidden viewport.
      const bounds = show ? lastViewport.current : hidden;
      const focus = show && !mirrorNative && pendingFocus.current;
      const terminal = show && !dock ? current.current.terminal : undefined;
      const terminalNode = body?.querySelector(".workspace-inline-terminal:not([hidden])");
      const terminalRect = terminalNode?.getBoundingClientRect();
      const nativeDock =
        show && dock
          ? {
              side: dock.side,
              width: dock.width,
              visible: dock.visible,
              dragging: passthrough,
              sidebar_insets:
                dock.inlineSidebar && sidebarRegion
                  ? {
                      top: Math.max(0, sidebarRegion.y),
                      bottom: Math.max(0, rect.height - sidebarRegion.y - sidebarRegion.height),
                    }
                  : undefined,
              panel:
                dock.terminal && terminalRect
                  ? {
                      position: dock.terminal,
                      size: dock.terminal === "bottom" ? terminalRect.height : terminalRect.width,
                    }
                  : undefined,
            }
          : undefined;
      const clipOverlays = (regions: Region[]) =>
        painting.reduce(
          (regions, overlay) =>
            regions.flatMap((region) => subtractRegion(region, relative(overlay))),
          regions,
        );
      // The pointer target may be wider than the visible separator. Keep its
      // cutout out of the paint mask so native dialogs can cover the boundary.
      const regions =
        nativeDock && baseRegions
          ? occluded
            ? baseRegions
            : clipOverlays(baseRegions)
          : undefined;
      const inputRegions =
        nativeDock && contentRegions
          ? occluded
            ? contentRegions
            : clipOverlays(contentRegions)
          : undefined;
      node.style.clipPath = regions
        ? `path("${regions.map((region) => `M${region.x} ${region.y}h${region.width}v${region.height}h${-region.width}Z`).join(" ")}")`
        : "";
      const signature = JSON.stringify([
        bounds,
        show,
        mirrorNative,
        focus,
        terminal,
        nativeDock,
        regions,
        inputRegions,
        passthrough,
      ]);
      if (signature === last) return pendingLayout;
      last = signature;
      const version = ++revision;
      clearTimeout(captureTimer);
      pendingLayout = (async () => {
        if (needsMirror && !mirrored) {
          await capture();
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
        if (disposed || version !== revision) return;
        await call("editor_extensions_layout", {
          id,
          bounds,
          visible: show && !occluded,
          mirror: mirrorNative,
          focus,
          terminal,
          dock: nativeDock,
          regions,
          inputRegions,
          passthrough,
        });
        if (disposed || version !== revision) return;
        mirrored = mirrorNative;
        if (show && !mirrorNative) pendingFocus.current = false;
        if (needsMirror && frozenFrame.current) {
          await capturing;
          await capture();
        } else if (needsMirror) void capture();
        else node.removeAttribute("data-mirrored");
      })().catch((error) => {
        if (version === revision) last = "";
        throw error;
      });
      return pendingLayout;
    };
    syncLayout.current = layout;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        void layout().catch(() => {});
      });
    };
    const resize = new ResizeObserver(update);
    resize.observe(node);
    const body = node.closest(".workspace-file-body");
    if (body) resize.observe(body);
    const slot = body?.querySelector(".workspace-git-lens-surface");
    if (slot) resize.observe(slot);
    const surface = node.closest(".tool-instance");
    const mutations = new MutationObserver((records) => {
      if (
        records.some(
          (record) =>
            record.target === surface ||
            (record.target instanceof Element && record.target.matches(overlays)) ||
            [...record.addedNodes, ...record.removedNodes].some(
              (item) =>
                item instanceof Element && (item.matches(overlays) || item.querySelector(overlays)),
            ),
        )
      )
        update();
    });
    mutations.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "data-state", "hidden"],
    });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      disposed = true;
      if (syncLayout.current === layout) syncLayout.current = async () => {};
      cancelAnimationFrame(frame);
      clearTimeout(captureTimer);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      document.removeEventListener("visibilitychange", update);
      void call("editor_extensions_layout", {
        id,
        bounds: hidden,
        visible: false,
        mirror: false,
      }).catch(() => {});
    };
  }, [id, phase]);

  useLayoutEffect(() => {
    void syncLayout.current().catch(() => {});
  }, [terminal, dock, visible, active, shown]);

  const preparing = phase === "starting";
  const usable = phase === "ready";
  const setupStep = Math.max(
    0,
    extensionPreparationStages.findIndex((item) => item.id === stage),
  );
  return (
    <div
      className="workspace-extension-editor"
      data-extension-host={id}
      data-sidebar-only={dock?.editor === false || undefined}
      hidden={!shown}
    >
      {panelFrame &&
        createPortal(
          <img
            className="extension-panel-frame"
            alt=""
            aria-hidden="true"
            draggable={false}
            src={panelFrame.source}
            style={{
              left: panelFrame.x,
              top: panelFrame.y,
              width: panelFrame.width,
              height: panelFrame.height,
              clipPath: terminalClip(panelFrame.terminal),
            }}
          />,
          panelFrame.container,
        )}
      {shown && toolbar}
      <div className="workspace-file-pane extension-editor-pane">
        <div
          ref={host}
          className="extension-native-host"
          data-panel-transition={panelFrame ? "" : undefined}
          style={{ clipPath: dock ? undefined : terminalClip(terminal), pointerEvents: "none" }}
          aria-label={translate(
            "支持 VS Code 扩展的代码编辑器",
            "Code editor to support VS Code extensions",
          )}
        >
          <img
            ref={mirror}
            className="extension-editor-mirror"
            alt={translate("代码编辑器画面", "Code editor interface.")}
            draggable={false}
          />
        </div>
        {dock?.editor !== false &&
          ((preparing && showLoading) || phase === "stopped" || phase === "unresponsive") && (
            <div className="extension-editor-status" role={preparing ? "status" : "alert"}>
              {preparing ? (
                <LoaderCircle size={24} className="spin" aria-hidden="true" />
              ) : (
                <Blocks size={24} aria-hidden="true" />
              )}
              <strong>
                {preparing
                  ? stage === "prepare" && download
                    ? translate("正在准备扩展环境", "Preparing to expand the environment.")
                    : translate("正在打开编辑器", "Opening editor in progress.")
                  : translate("扩展编辑器需要恢复", "Extension editor needs to be restored")}
              </strong>
              <ol
                className="extension-preparation-steps"
                aria-label={translate("编辑器启动进度", "Editor start progress")}
              >
                {extensionPreparationStages.map((item, index) => (
                  <li
                    key={item.id}
                    data-state={
                      index < setupStep ? "complete" : index === setupStep ? "current" : "pending"
                    }
                    aria-current={index === setupStep ? "step" : undefined}
                  >
                    <span className="extension-preparation-step-number" aria-hidden="true">
                      {index < setupStep ? <Check size={12} /> : index + 1}
                    </span>
                    {item.label}
                    {index === setupStep && !preparing && (
                      <span className="extension-preparation-failed">
                        {translate("未完成", "Incomplete")}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
              {!preparing && error && <MessageFeedback>{error}</MessageFeedback>}
              <p>
                {preparing
                  ? extensionPreparationMessage(stage, download)
                  : translate(
                      "文件可继续查看和编辑，请重新连接扩展。",
                      "File can continue to be viewed and edited. Please reconnect to the extension.",
                    )}
              </p>
              <p className="extension-preparation-time" aria-live="off">
                {translate("已用时 ", "Used ")}
                {elapsed}
                {translate(" 秒", " sec")}
                {preparing && elapsed >= 10
                  ? translate(
                      " · 仍在等待当前阶段完成",
                      " Still waiting for current stage to complete.",
                    )
                  : ""}
              </p>
              {preparing &&
              stage === "prepare" &&
              download?.total &&
              download.phase === "download" ? (
                <progress
                  aria-label={translate(
                    "编辑器环境下载进度",
                    "Editor environment download progress",
                  )}
                  max={download.total}
                  value={download.bytes}
                />
              ) : null}
              <div>
                {!preparing && (
                  <Button
                    aria-label={translate("重启扩展编辑器", "Restart extension editor.")}
                    onClick={restart}
                  >
                    {translate("重新连接扩展", "Reconnect extension.")}
                  </Button>
                )}
                <Button
                  disabled={!preparing && hasDirty}
                  onClick={() => {
                    if (preparing) void call("editor_extensions_cancel");
                    onFallback();
                  }}
                >
                  {preparing
                    ? translate("取消", "Cancel")
                    : translate("继续查看文件", "Continue viewing files.")}
                </Button>
              </div>
            </div>
          )}
        {error && usable && <MessageFeedback>{error}</MessageFeedback>}
      </div>
    </div>
  );
}
