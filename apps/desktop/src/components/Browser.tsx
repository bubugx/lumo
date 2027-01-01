import { t as translate } from "../lib/i18n";
import { ToolIconButton } from "./Tooltip";
import { PagedFilePreview } from "./PagedFilePreview";
import { VisualAnnotation } from "@lumo/ui/visual-annotation";
import { attachVisualAnnotation } from "../lib/visual-annotation";
import { ArtifactPreview } from "./ArtifactPreview";
import { WorkspaceCode } from "./WorkspaceCode";
import { FileReferenceButton, FileReferenceMenu } from "./FileReferenceMenu";
import { RefreshButton } from "./RefreshButton";
import type { MirrorViewport } from "./ToolSurface";
import { artifactPath, previewKind } from "../lib/file-preview";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, Globe, MousePointer2, Pencil } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { normalizeBrowserUrl } from "../lib/browser";
import { pollBrowser } from "../lib/browser-poll";
import { restoreToolTab } from "../lib/tool-resources";
import { teamChatKeyFromToolContext, useToolDock, type ToolTab } from "../lib/tool-dock";
export type BrowserReference = {
  url: string;
  title: string;
  selector: string;
  tag: string;
  text: string;
  html: string;
  annotation?: string;
  bounds: { x: number; y: number; width: number; height: number };
};
const hiddenBounds = { x: 0, y: 0, width: 0, height: 0 };
const browserLoadTimeout = 15_000;
const nativeOperations = new Map<string, Promise<unknown>>();
const backgroundSnapshots = new Map<
  string,
  { url: string; snapshotWidth?: number; capture: Promise<string | null> }
>();

function backgroundSnapshot(tabId: string, url: string, snapshotWidth?: number) {
  const pending = backgroundSnapshots.get(tabId);
  if (pending) {
    if (pending.url === url && pending.snapshotWidth === snapshotWidth) return pending.capture;
    // Keep only one capture in flight and discard frames for a different URL or output width.
    return pending.capture.then(
      () => null,
      () => null,
    );
  }
  const capture = call<string | null>("browser_snapshot", { tabId, snapshotWidth }).finally(() =>
    backgroundSnapshots.delete(tabId),
  );
  backgroundSnapshots.set(tabId, { url, snapshotWidth, capture });
  return capture;
}

const painted = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

async function overlaySnapshot(tabId: string, url: string) {
  let timer: number | undefined;
  let expired = false;
  try {
    return await Promise.race([
      backgroundSnapshot(tabId, url)
        .then(async (source) => {
          if (!source || expired) return;
          const image = new Image();
          image.src = source;
          await image.decode();
          return source;
        })
        .catch(() => undefined),
      // The native surface must yield to input menus and dialogs even when
      // WebKit is too busy to supply a still frame.
      new Promise<undefined>((resolve) => {
        timer = window.setTimeout(() => {
          expired = true;
          resolve(undefined);
        }, 80);
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}

function pickerTheme() {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const colors = [
    "surface",
    "soft",
    "hover",
    "border",
    "input-border",
    "text",
    "muted",
    "accent",
    "on-accent",
    "link",
  ];
  return {
    scheme: root.dataset.theme === "dark" ? "dark" : "light",
    colors: Object.fromEntries(
      colors.map((color) => [color, styles.getPropertyValue(`--${color}`).trim()]),
    ),
  };
}

function browserOperation<T>(tabId: string, operation: () => Promise<T>): Promise<T> {
  const next = (nativeOperations.get(tabId) || Promise.resolve()).catch(() => {}).then(operation);
  nativeOperations.set(tabId, next);
  void next
    .finally(() => {
      if (nativeOperations.get(tabId) === next) nativeOperations.delete(tabId);
    })
    .catch(() => {});
  return next;
}

export function Browser({
  visible,
  tab,
  startTools,
  mirror = false,
  surfaceSize = { width: 960, height: 640 },
  mirrorViewport,
}: {
  visible: boolean;
  tab: ToolTab;
  startTools?: ReactNode;
  mirror?: boolean;
  surfaceSize?: { width: number; height: number };
  mirrorViewport?: MirrorViewport;
}) {
  const pixelMirror = mirror && desktop && /Mac/i.test(navigator.platform);
  const mirrorWidth = mirrorViewport?.width;
  const mirrorHeight = mirrorViewport?.height;
  const snapshotWidth = mirrorViewport?.snapshotWidth;
  const hasMirrorViewport = Boolean(mirrorViewport);
  const mirrorFit = useRef<Promise<number | null> | undefined>(undefined);
  const mirrorImage = useRef<HTMLImageElement>(null);
  const [resizeSnapshot, setResizeSnapshot] = useState<string>();
  const mirrorRef = useRef(mirror);
  mirrorRef.current = mirror && visible;
  const tabId = tab.browserId || tab.id;
  const [url, setUrl] = useState("");
  const [current, setCurrent] = useState("");
  const hasPage = Boolean(current);
  const [localFile, setLocalFile] = useState<{
    path: string;
    content: string;
    paged?: boolean;
  } | null>(null);
  const navigationId = useRef(0);
  const layoutId = useRef(0);
  const refreshLayout = useRef<() => void>(() => {});
  const localFileRef = useRef(localFile);
  localFileRef.current = localFile;
  const [picking, setPicking] = useState(false);
  const teamChat = !!teamChatKeyFromToolContext(tab.sessionId);
  const activeSession = useHub((s) => (teamChat ? "" : s.activeSession));
  const [annotation, setAnnotation] = useState<{ source: string; sessionId: string } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const annotationGeneration = useRef(0);
  const captureSupported = desktop && /Mac/i.test(navigator.platform);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [showAllSites, setShowAllSites] = useState(false);
  const navigating = useRef("");
  const navigationFailed = useRef(false);
  const localPreview = useRef("");
  const localSource = useRef<{ source: string; url: string } | null>(null);
  const filePath =
    localFile?.path ||
    (localSource.current ? artifactPath(localSource.current.source.split("#")[0]) : null);
  const fileReference =
    !teamChat && filePath && (tab.sessionId || activeSession)
      ? { cwd: "", path: filePath, sessionId: tab.sessionId || activeSession }
      : undefined;
  const host = useRef<HTMLDivElement>(null);
  const history = useRef<string[]>([]),
    index = useRef(-1);
  const [recentSites, setRecentSites] = useState<
    Array<{ url: string; title: string; visitedAt: number }>
  >([]);
  const notify = useHub((s) => s.notify);
  useEffect(() => {
    if (!loading) return;
    // Failed or superseded native navigations can omit the Finished event.
    const timer = setTimeout(() => {
      navigationFailed.current = true;
      setLoading(false);
    }, browserLoadTimeout);
    return () => clearTimeout(timer);
  }, [current, loading]);
  useLayoutEffect(() => {
    setAnnotation(null);
    setCapturing(false);
    return () => {
      annotationGeneration.current++;
    };
  }, [current, visible, activeSession, tabId]);
  useEffect(() => {
    if (!pixelMirror || !visible || !current || localFile || annotation || !hasMirrorViewport)
      return;
    let disposed = false;
    const polling = pollBrowser(
      async () => {
        const fit = mirrorFit.current;
        const width = await fit;
        if (!width || disposed || document.hidden || fit !== mirrorFit.current) return;
        const source = await backgroundSnapshot(tabId, current, width);
        if (disposed || document.hidden || fit !== mirrorFit.current) return;
        if (!source) throw Error("Browser frame unavailable");
        if (mirrorImage.current?.getAttribute("src") === source) return;
        const image = new Image();
        image.src = source;
        await image.decode();
        if (!disposed && !document.hidden && fit === mirrorFit.current && mirrorImage.current)
          mirrorImage.current.src = source;
      },
      1000,
      () => !document.hidden,
    );
    document.addEventListener("visibilitychange", polling.wake);
    return () => {
      disposed = true;
      polling.stop();
      document.removeEventListener("visibilitychange", polling.wake);
    };
  }, [pixelMirror, visible, current, tabId, localFile, annotation, hasMirrorViewport]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("lumo.browser-history") || "[]");
      if (Array.isArray(saved)) setRecentSites(saved.slice(0, 12));
    } catch {
      setRecentSites([]);
    }
  }, []);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    const unsubscribers: (() => void)[] = [];
    const listenTo = <T,>(name: string, cb: (data: T) => void) => {
      void listen<T>(
        name,
        (e) => !disposed && (e.payload as { tabId?: string })?.tabId === tabId && cb(e.payload),
        {
          target: "main",
        },
      ).then((off) => {
        if (disposed) off();
        else unsubscribers.push(off);
      });
    };
    listenTo<{
      url: string;
      loading?: boolean;
      failed?: boolean;
      title?: string;
      faviconUrls?: string[];
      restore?: boolean;
    }>("browser-state", (data) => {
      if (data.restore) {
        if (mirrorRef.current && ["workbench", "inbox"].includes(useHub.getState().page))
          restoreToolTab(useToolDock.getState().tabs.find((t) => t.id === tab.id) || tab);
        return;
      }
      if (localFileRef.current) return;
      if (!/^https?:\/\//i.test(data.url)) return;
      const changed = navigating.current !== data.url;
      navigating.current = data.url;
      setCurrent(data.url);
      const displayUrl =
        localSource.current &&
        data.url.startsWith(localSource.current.url.split("/").slice(0, 4).join("/") + "/")
          ? localSource.current.source
          : data.url;
      if (changed) setUrl(displayUrl);
      const title =
        data.title ||
        (displayUrl.startsWith("file:")
          ? decodeURIComponent(
              new URL(displayUrl).pathname.split("/").pop() || translate("本地文件", "Local File"),
            )
          : new URL(data.url).host);
      const dock = useToolDock.getState();
      const existing = dock.tabs.find((item) => item.id === tab.id);
      if (!existing) return;
      const urlChanged = existing.url !== displayUrl;
      const faviconUrls = data.faviconUrls ?? (urlChanged ? undefined : existing.faviconUrls);
      if (
        urlChanged ||
        existing.title !== title ||
        faviconUrls?.join("\n") !== existing.faviconUrls?.join("\n")
      )
        dock.patch(tab.id, { url: displayUrl, title, faviconUrls });
      if (data.loading !== undefined) {
        navigationFailed.current = data.failed === true;
        setLoading(data.loading);
      }
    });
    listenTo<{ active: boolean }>("browser-picker", (data) => setPicking(data.active));
    listenTo<{ message: string }>("browser-notice", ({ message }) => {
      setLoading(false);
      notify(message);
    });
    listenTo<BrowserReference>("browser-element-selected", (data) => {
      setPicking(false);
      window.dispatchEvent(new CustomEvent("lumo:browser-reference", { detail: data }));
    });
    return () => {
      disposed = true;
      unsubscribers.forEach((off) => off());
    };
  }, [tabId]);
  useEffect(() => {
    if (!desktop || !visible || !hasPage || localFile) return;
    const polling = pollBrowser(
      () => call<void>("browser_action", { action: "sync", tabId }),
      500,
      () => !document.hidden,
    );
    window.addEventListener("focus", polling.wake);
    document.addEventListener("visibilitychange", polling.wake);
    return () => {
      polling.stop();
      window.removeEventListener("focus", polling.wake);
      document.removeEventListener("visibilitychange", polling.wake);
    };
  }, [tabId, visible, hasPage, localFile]);
  useEffect(() => {
    if (!desktop || !picking) return;
    const syncTheme = () =>
      void call("browser_action", {
        action: "pick-theme",
        tabId,
        pickerTheme: pickerTheme(),
      }).catch(() => {});
    window.addEventListener("lumo:theme-change", syncTheme);
    return () => window.removeEventListener("lumo:theme-change", syncTheme);
  }, [picking, tabId]);
  const setNativeLayout = useCallback(
    (bounds: typeof hiddenBounds, visible: boolean, mirror = false, passthrough = false) => {
      const requestId = ++layoutId.current;
      return browserOperation(tabId, () => {
        if (requestId !== layoutId.current) return Promise.resolve();
        return call("browser_layout", { tabId, bounds, visible, mirror, passthrough });
      });
    },
    [tabId],
  );
  useLayoutEffect(() => {
    if (!desktop) return;
    return () => {
      ++navigationId.current;
      ++layoutId.current;
      void browserOperation(tabId, () => call("browser_close", { tabId })).catch((e) =>
        notify(errorText(e)),
      );
      if (localPreview.current)
        void call("close_html_preview", { id: localPreview.current }).catch(() => {});
      localPreview.current = "";
      navigating.current = "";
      navigationFailed.current = false;
    };
  }, [tabId, notify]);
  useLayoutEffect(() => {
    const element = host.current;
    if (!desktop || !element || !visible || localFile || !current || annotation) {
      if (desktop) void setNativeLayout(hiddenBounds, false).catch(() => {});
      return;
    }
    if (pixelMirror) {
      if (!mirrorWidth || !mirrorHeight || !snapshotWidth) return;
      const park = () => {
        // Capture after the parked view has had time to reflow at the new size.
        mirrorFit.current = setNativeLayout(
          { ...hiddenBounds, width: mirrorWidth, height: mirrorHeight },
          true,
          true,
        ).then(
          async () => {
            await painted();
            return snapshotWidth;
          },
          (e) => {
            notify(errorText(e));
            return null;
          },
        );
      };
      refreshLayout.current = park;
      park();
      return () => {
        mirrorFit.current = undefined;
        refreshLayout.current = () => {};
        void setNativeLayout(hiddenBounds, false).catch(() => {});
      };
    }
    let frame = 0;
    let lastLayout = "";
    let revision = 0,
      disposed = false;
    let preparing: Promise<string | undefined> | undefined;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect();
        const pane = element.closest(".tool-pane")?.getBoundingClientRect() || rect;
        const left = Math.max(rect.left, pane.left, 0);
        const top = Math.max(rect.top, pane.top, 0);
        const right = Math.min(rect.right, pane.right, window.innerWidth);
        const bottom = Math.min(rect.bottom, pane.bottom, window.innerHeight);
        const dragging = !!document.querySelector(".resize-shield");
        const passthrough = dragging && /Mac/i.test(navigator.platform);
        const blocked = !!document.querySelector(overlay) || (dragging && !passthrough);
        const bounds = { x: left, y: top, width: right - left, height: bottom - top };
        const show = element.isConnected && !blocked && bounds.width > 0 && bounds.height > 0;
        const signature = JSON.stringify([show ? bounds : "hidden", dragging]);
        if (signature === lastLayout) return;
        lastLayout = signature;
        const version = ++revision;
        void (async () => {
          if (blocked) {
            const source = await (preparing ??= overlaySnapshot(tabId, current));
            if (disposed || revision !== version) return;
            if (source) {
              setResizeSnapshot(source);
              await painted();
            }
          }
          if (disposed || revision !== version) return;
          await setNativeLayout(show ? bounds : hiddenBounds, show, mirror, passthrough);
          if (!dragging && !blocked) {
            await painted();
            if (disposed || revision !== version) return;
            preparing = undefined;
            setResizeSnapshot(undefined);
          }
        })().catch((e) => {
          if (!disposed && revision === version) notify(errorText(e));
        });
      });
    };
    refreshLayout.current = () => {
      lastLayout = "";
      update();
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    const shell = element.closest(".app-shell");
    if (shell) observer.observe(shell);
    // Native webviews paint above the DOM top layer, including editor popovers.
    const overlay =
      ".modal-shade, [data-editor-suggestions], [data-radix-popper-content-wrapper]:not(:has(> .tool-tooltip)), dialog[open], .lumo-message, .toast";
    const layoutSelector = `${overlay}, .resize-shield`;
    const mutations = new MutationObserver((records) => {
      if (
        records.some((record) =>
          [...record.addedNodes, ...record.removedNodes].some(
            (node) =>
              node instanceof Element &&
              (node.matches(layoutSelector) || node.querySelector(layoutSelector)),
          ),
        )
      )
        update();
    });
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    update();
    return () => {
      disposed = true;
      setResizeSnapshot(undefined);
      refreshLayout.current = () => {};
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      void setNativeLayout(hiddenBounds, false).catch(() => {});
    };
  }, [
    current,
    visible,
    mirror,
    pixelMirror,
    mirrorWidth,
    mirrorHeight,
    snapshotWidth,
    notify,
    localFile,
    annotation,
    setNativeLayout,
  ]);
  const navigate = async (input = url, historyIndex?: number) => {
    const requestId = ++navigationId.current;
    try {
      const requested = normalizeBrowserUrl(input);
      let target = requested;
      let file: { path: string; content: string; paged?: boolean } | null = null;
      if (target.startsWith("file:")) {
        if (!desktop)
          throw Error(
            translate("本地文件请在客户端中打开", "Local files should be opened in the client."),
          );
        const fileUrl = new URL(target);
        let path = decodeURIComponent(fileUrl.pathname);
        if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
        const kind = previewKind(path);
        const text = ["code", "markdown", "html"].includes(kind);
        const size = text
          ? await call<number>("read_preview_size", { cwd: "", path }).catch(() => 0)
          : 0;
        const paged = size > (kind === "html" ? 3.5 : 4) * 1024 * 1024;
        const content =
          text && !paged ? await call<string>("read_preview_file", { cwd: "", path }) : "";
        if (requestId !== navigationId.current) return;
        if (kind !== "html" || paged) {
          file = { path, content, paged };
          localSource.current = null;
          if (localPreview.current)
            void call("close_html_preview", { id: localPreview.current }).catch(() => {});
          localPreview.current = "";
        } else {
          const preview = await call<{ id: string; url: string }>("open_html_preview", {
            cwd: "",
            path,
            content,
          });
          if (requestId !== navigationId.current) {
            void call("close_html_preview", { id: preview.id }).catch(() => {});
            return;
          }
          const previous = localPreview.current;
          localPreview.current = preview.id;
          if (previous) void call("close_html_preview", { id: previous }).catch(() => {});
          target = preview.url + fileUrl.hash;
          localSource.current = { source: requested, url: preview.url };
        }
      } else if (
        !localSource.current ||
        !target.startsWith(new URL(localSource.current.url).origin + "/")
      ) {
        localSource.current = null;
      }
      if (requestId !== navigationId.current) return;
      setLocalFile(file);
      if (navigating.current === target && !file && !navigationFailed.current) return;
      navigationFailed.current = false;
      navigating.current = target;
      setUrl(requested);
      setCurrent(target);
      useToolDock.getState().patch(tab.id, {
        url: requested,
        faviconUrls: undefined,
        title: requested.startsWith("file:")
          ? decodeURIComponent(
              new URL(requested).pathname.split("/").pop() || translate("本地文件", "Local File"),
            )
          : new URL(target).host,
      });
      setPicking(false);
      if (historyIndex !== undefined) index.current = historyIndex;
      else if (history.current[index.current] !== requested) {
        history.current = [...history.current.slice(0, index.current + 1), requested];
        index.current = history.current.length - 1;
      }
      const entry = {
        url: requested,
        title: requested.startsWith("file:")
          ? decodeURIComponent(
              new URL(requested).pathname.split("/").pop() || translate("本地文件", "Local File"),
            )
          : new URL(target).host,
        visitedAt: Date.now(),
      };
      setRecentSites((previous) => {
        const next = [entry, ...previous.filter((item) => item.url !== requested)].slice(0, 12);
        try {
          localStorage.setItem("lumo.browser-history", JSON.stringify(next));
        } catch {
          /* storage unavailable */
        }
        return next;
      });
      if (file) {
        setLoading(false);
        await setNativeLayout(hiddenBounds, false);
      } else if (desktop) {
        const r = host.current?.getBoundingClientRect();
        const toolbarHeight = parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--browser-toolbar-height"),
        );
        setLoading(true);
        await browserOperation(tabId, () => {
          if (requestId !== navigationId.current) return Promise.resolve();
          return call("browser_open", {
            tabId,
            url: target,
            bounds: {
              x: 0,
              y: 0,
              width: mirrorWidth ?? (mirror || !r?.width ? surfaceSize.width : r.width),
              height:
                mirrorHeight ??
                (mirror || !r?.height ? Math.max(1, surfaceSize.height - toolbarHeight) : r.height),
            },
            mirror,
            visible: false,
          });
        });
        if (requestId === navigationId.current) refreshLayout.current();
      }
    } catch (e) {
      if (requestId !== navigationId.current) return;
      navigating.current = "";
      navigationFailed.current = true;
      setLoading(false);
      notify(errorText(e));
    }
  };
  useEffect(() => {
    if (tab.url) void navigate(tab.url);
  }, [tab.revision]);
  const action = async (action: "back" | "forward" | "reload" | "pick") => {
    try {
      if (localFile) {
        if (action === "reload") await navigate(current, index.current);
        else if (action === "back" || action === "forward") {
          const next = index.current + (action === "back" ? -1 : 1);
          if (history.current[next]) await navigate(history.current[next], next);
        }
        return;
      }
      if (action === "reload" && localSource.current) {
        await navigate(localSource.current.source, index.current);
        return;
      }
      if (desktop)
        await call("browser_action", {
          action,
          tabId,
          pickerTheme: action === "pick" ? pickerTheme() : undefined,
        });
      else if (action === "reload") setRevision((r) => r + 1);
      else if (action === "back" || action === "forward") {
        const next = index.current + (action === "back" ? -1 : 1);
        if (history.current[next]) {
          index.current = next;
          setCurrent(history.current[next]);
          setUrl(history.current[next]);
        }
      }
    } catch (e) {
      notify(errorText(e));
    }
  };
  const startAnnotation = async () => {
    if (capturing || !activeSession) return;
    if (annotation) {
      setAnnotation(null);
      return;
    }
    const generation = ++annotationGeneration.current;
    setCapturing(true);
    try {
      if (picking) await call("browser_action", { action: "pick", tabId });
      const source = await call<string | null>("browser_snapshot", { tabId });
      if (generation !== annotationGeneration.current) return;
      if (!source)
        throw Error(
          translate(
            "无法截取当前网页，请稍后重试",
            "Could not capture the page. Try again shortly.",
          ),
        );
      await setNativeLayout(hiddenBounds, false, mirror);
      if (generation === annotationGeneration.current)
        setAnnotation({ source, sessionId: activeSession });
      else refreshLayout.current();
    } catch (error) {
      if (generation === annotationGeneration.current) notify(errorText(error));
    } finally {
      if (generation === annotationGeneration.current) setCapturing(false);
    }
  };
  return (
    <div className="browser-view">
      <form
        className="browser-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void navigate();
        }}
      >
        <div className="browser-history">
          <ToolIconButton
            tooltipSide="top"
            className="icon-button"
            tooltip={translate("后退", "Back")}
            disabled={!current}
            onClick={() => void action("back")}
          >
            <ArrowLeft size={15} />
          </ToolIconButton>
          <ToolIconButton
            tooltipSide="top"
            className="icon-button"
            tooltip={translate("前进", "Forward")}
            disabled={!current}
            onClick={() => void action("forward")}
          >
            <ArrowRight size={15} />
          </ToolIconButton>
          <RefreshButton
            title={translate("刷新网页", "Refresh Web Page")}
            tooltipSide="top"
            disabled={!current}
            loading={loading}
            size={15}
            onRefresh={async () => {
              await action("reload");
              if (localFile) setRevision((value) => value + 1);
            }}
          />
        </div>
        <ToolIconButton
          tooltipSide="top"
          className={`icon-button browser-pick ${picking ? "selected" : ""}`}
          tooltip={
            desktop
              ? translate("选择并标注节点", "Select and annotate nodes")
              : translate(
                  "节点选择请在桌面应用中使用",
                  "Node selection please use in desktop application",
                )
          }
          aria-label={translate("选择并标注节点", "Select and annotate nodes")}
          aria-pressed={picking}
          disabled={!desktop || !current || !!localFile || !!annotation || capturing}
          onClick={() => void action("pick")}
        >
          <MousePointer2 size={15} />
        </ToolIconButton>
        <ToolIconButton
          loading={capturing}
          tooltipSide="top"
          className={`icon-button browser-pick ${annotation ? "selected" : ""}`}
          tooltip={
            captureSupported
              ? translate("圈画网页并提问", "Sketch a webpage and ask a question")
              : translate(
                  "网页圈画目前支持 macOS 桌面端",
                  "Web circle painting currently supports macos desktop end",
                )
          }
          aria-label={translate("圈画网页并提问", "Sketch a webpage and ask a question")}
          aria-pressed={!!annotation}
          disabled={
            !captureSupported || !current || !!localFile || loading || capturing || !activeSession
          }
          onClick={() => void startAnnotation()}
        >
          <Pencil size={15} />
        </ToolIconButton>
        <UiInput
          aria-label={translate("浏览器地址", "Browser Address")}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={translate(
            "输入网址或本地文件路径",
            "Enter the path to the address or local file",
          )}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <FileReferenceButton target={fileReference} tooltipSide="top" />
        <ToolIconButton
          tooltipSide="top"
          className="icon-button"
          tooltip={translate("在系统浏览器中打开", "Open in system browser")}
          disabled={!current}
          onClick={() => {
            if (desktop)
              void call("browser_external", { url: current }).catch((e) => notify(errorText(e)));
            else
              void openUrl(current).catch(() =>
                window.open(current, "_blank", "noopener,noreferrer"),
              );
          }}
        >
          <ExternalLink size={15} />
        </ToolIconButton>
      </form>
      {picking && (
        <div className="browser-picker-hint">
          {translate(
            "点击元素后就地标注，再添加到会话 · Esc 取消",
            "Click on the element to mark the place and then add to session. Esc Cancel",
          )}
        </div>
      )}
      <div ref={host} className="browser-surface">
        {annotation && (
          <VisualAnnotation
            source={annotation.source}
            onClose={() => setAnnotation(null)}
            onAttach={async (data) => {
              await attachVisualAnnotation(
                annotation.sessionId,
                translate("网页标注.png", "Web page annotation.png"),
                data,
              );
              setAnnotation(null);
            }}
          />
        )}
        {localFile && (
          <div className="browser-local-file" key={localFile.path}>
            {localFile.paged ? (
              <FileReferenceMenu target={fileReference}>
                <PagedFilePreview cwd="" path={localFile.path} key={revision} />
              </FileReferenceMenu>
            ) : previewKind(localFile.path) === "code" ? (
              <WorkspaceCode
                path={localFile.path}
                value={localFile.content}
                dark={document.documentElement.dataset.theme === "dark"}
                fileReference={fileReference}
              />
            ) : (
              <FileReferenceMenu target={fileReference}>
                <ArtifactPreview
                  cwd=""
                  path={localFile.path}
                  content={localFile.content}
                  revision={revision}
                  imageSessionId={fileReference?.sessionId}
                />
              </FileReferenceMenu>
            )}
          </div>
        )}
        {pixelMirror && current && !localFile && !annotation && (
          <img ref={mirrorImage} className="browser-pixel-mirror" alt="" draggable={false} />
        )}
        {resizeSnapshot && !pixelMirror && (
          <img
            className="browser-pixel-mirror"
            src={resizeSnapshot}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
        )}
        {!current && (
          <div className={`browser-start-page ${showAllSites ? "expanded" : ""}`}>
            {startTools}
            {recentSites.length > 0 && (
              <section
                className={`browser-recent ${showAllSites ? "expanded" : ""}`}
                aria-label={translate("最近打开的网站", "Recently opened websites")}
              >
                <div className="browser-recent-title">
                  {translate("最近打开", "Recently Opened")}
                </div>
                <div className="browser-recent-list">
                  {(showAllSites ? recentSites : recentSites.slice(0, 5)).map((site) => (
                    <UiButton key={site.url} onClick={() => void navigate(site.url)}>
                      <Globe size={14} />
                      <span>
                        <b>{site.title}</b>
                        <small>{site.url}</small>
                      </span>
                    </UiButton>
                  ))}
                </div>
                {recentSites.length > 5 && (
                  <UiButton
                    className="browser-recent-toggle"
                    aria-expanded={showAllSites}
                    onClick={() => setShowAllSites((value) => !value)}
                  >
                    {showAllSites
                      ? translate("收起", "Collapse")
                      : translate(
                          "展开其余 {0} 个网站",
                          "Expand the remaining {0} websites",
                          recentSites.length - 5,
                        )}
                  </UiButton>
                )}
              </section>
            )}
          </div>
        )}
        {current && !desktop && (
          <iframe
            key={revision}
            src={current}
            title={translate("工作区浏览器", "Workspace browser")}
            sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
            referrerPolicy="no-referrer"
          />
        )}
      </div>
    </div>
  );
}
