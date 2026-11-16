import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Loader2,
  MousePointer2,
  RefreshCw,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { normalizeBrowserUrl } from "../lib/browser";
import { restoreToolTab } from "../lib/tool-resources";
import { useToolDock, type ToolTab } from "../lib/tool-dock";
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
export function Browser({ visible, tab, startTools, mirror = false, surfaceSize = { width: 960, height: 640 } }: { visible: boolean; tab: ToolTab; startTools?: ReactNode; mirror?: boolean; surfaceSize?: { width: number; height: number } }) {
  const pixelMirror = mirror && desktop && /Mac/i.test(navigator.platform);
  const mirrorImage = useRef<HTMLImageElement>(null);
  const mirrorRef = useRef(mirror);
  mirrorRef.current = mirror;
  const tabId = tab.browserId || tab.id;
  const [url, setUrl] = useState("");
  const [current, setCurrent] = useState("");
  const [picking, setPicking] = useState(false);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [showAllSites, setShowAllSites] = useState(false);
  const navigating = useRef("");
  const host = useRef<HTMLDivElement>(null);
  const history = useRef<string[]>([]),
    index = useRef(-1);
  const [recentSites, setRecentSites] = useState<
    Array<{ url: string; title: string; visitedAt: number }>
  >([]);
  const notify = useHub((s) => s.notify);
  useEffect(() => {
    if (!pixelMirror || !visible || !current) return;
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const capture = async () => {
      try {
        const source = await call<string | null>("browser_snapshot", { tabId });
        if (disposed || !source) return;
        const image = new Image(); image.src = source; await image.decode();
        if (!disposed && mirrorImage.current) mirrorImage.current.src = source;
      } catch { /* Retain the previous frame while navigation finishes. */ }
      finally { if (!disposed) timer = setTimeout(capture, 500); }
    };
    void capture();
    return () => { disposed = true; clearTimeout(timer); };
  }, [pixelMirror, visible, current, tabId]);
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
        (e) =>
          !disposed &&
          (e.payload as { tabId?: string })?.tabId === tabId &&
          cb(e.payload),
        {
          target: "main",
        },
      ).then((off) => {
        if (disposed) off();
        else unsubscribers.push(off);
      });
    };
    listenTo<{ url: string; loading?: boolean; title?: string; restore?: boolean }>(
      "browser-state",
      (data) => {
        if (data.restore) {
          if (mirrorRef.current) restoreToolTab(useToolDock.getState().tabs.find(t => t.id === tab.id) || tab);
          return;
        }
        if (!/^https?:\/\//i.test(data.url)) return;
        navigating.current = data.url;
        setCurrent(data.url);
        setUrl(data.url);
        useToolDock
          .getState()
          .patch(tab.id, {
            url: data.url,
            title: data.title || new URL(data.url).host,
          });
        if (data.loading !== undefined) setLoading(data.loading);
      },
    );
    listenTo<{ active: boolean }>("browser-picker", (data) =>
      setPicking(data.active),
    );
    listenTo<{ message: string }>("browser-notice", ({ message }) => {
      setLoading(false);
      notify(message);
    });
    listenTo<BrowserReference>("browser-element-selected", (data) => {
      setPicking(false);
      window.dispatchEvent(
        new CustomEvent("lumo:browser-reference", { detail: data }),
      );
    });
    return () => {
      disposed = true;
      unsubscribers.forEach((off) => off());
    };
  }, [tabId]);
  useLayoutEffect(() => {
    if (!desktop || !host.current) return;
    if (!visible) {
      void call("browser_layout", {
        tabId,
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        visible: false,
      }).catch(() => {});
      return;
    }
    let frame = 0;
    let lastLayout = "";
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = host.current?.getBoundingClientRect();
        if (!rect) return;
        const blocked = !!document.querySelector(
          ".modal-shade, [data-radix-popper-content-wrapper]",
        );
        const layout = {
          tabId,
          bounds: {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          },
          mirror,
          visible:
            visible &&
            !!current &&
            !blocked &&
            rect.width > 0 &&
            rect.height > 0,
        };
        const signature = JSON.stringify(layout);
        if (signature === lastLayout) return;
        lastLayout = signature;
        void call("browser_layout", layout).catch((e) => notify(errorText(e)));
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(host.current);
    const mutations = new MutationObserver(update);
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", update);
      void call("browser_layout", {
        tabId,
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        visible: false,
      });
    };
  }, [current, visible, mirror, notify, tabId]);
  useEffect(
    () => () => {
      if (desktop) void call("browser_close", { tabId }).catch(() => {});
    },
    [tabId],
  );
  const navigate = async (input = url) => {
    try {
      const target = normalizeBrowserUrl(input);
      if (navigating.current === target) return;
      navigating.current = target;
      setUrl(target);
      setCurrent(target);
      useToolDock
        .getState()
        .patch(tab.id, { url: target, title: new URL(target).host });
      setPicking(false);
      history.current = [
        ...history.current.slice(0, index.current + 1),
        target,
      ];
      index.current = history.current.length - 1;
      const entry = { url: target, title: new URL(target).host, visitedAt: Date.now() };
      setRecentSites((previous) => {
        const next = [entry, ...previous.filter((item) => item.url !== target)].slice(0, 12);
        try { localStorage.setItem("lumo.browser-history", JSON.stringify(next)); } catch { /* storage unavailable */ }
        return next;
      });
      if (desktop && host.current) {
        const r = host.current.getBoundingClientRect();
        setLoading(true);
        await call("browser_open", {
          tabId,
          url: target,
          bounds: { x: Math.max(0, r.x), y: Math.max(0, r.y), width: mirror ? surfaceSize.width : r.width, height: mirror ? surfaceSize.height : r.height },
          mirror,
        });
      }
    } catch (e) {
      navigating.current = "";
      setLoading(false);
      notify(errorText(e));
    }
  };
  useEffect(() => {
    if (tab.url) void navigate(tab.url);
  }, [tab.revision]);
  const action = async (action: "back" | "forward" | "reload" | "pick") => {
    try {
      if (desktop) await call("browser_action", { action, tabId });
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
          <UiButton
            type="button"
            className="icon-button"
            title="后退"
            disabled={!current}
            onClick={() => void action("back")}
          >
            <ArrowLeft size={15} />
          </UiButton>
          <UiButton
            type="button"
            className="icon-button"
            title="前进"
            disabled={!current}
            onClick={() => void action("forward")}
          >
            <ArrowRight size={15} />
          </UiButton>
          <UiButton
            type="button"
            className="icon-button"
            title="刷新网页"
            disabled={!current}
            onClick={() => void action("reload")}
          >
            {loading ? (
              <Loader2 size={15} className="spin" />
            ) : (
              <RefreshCw size={15} />
            )}
          </UiButton>
        </div>
        <UiButton
          type="button"
          className={`icon-button browser-pick ${picking ? "selected" : ""}`}
          title={desktop ? "选择并标注节点" : "节点选择请在桌面应用中使用"}
          aria-label="选择并标注节点"
          aria-pressed={picking}
          disabled={!desktop || !current}
          onClick={() => void action("pick")}
        >
          <MousePointer2 size={15} />
        </UiButton>
        <UiInput
          aria-label="浏览器地址"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="输入网址"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <UiButton
          type="button"
          className="icon-button"
          title="在系统浏览器中打开"
          disabled={!current}
          onClick={() => {
            if (desktop)
              void call("browser_external", { url: current }).catch((e) =>
                notify(errorText(e)),
              );
            else
              void openUrl(current).catch(() =>
                window.open(current, "_blank", "noopener,noreferrer"),
              );
          }}
        >
          <ExternalLink size={15} />
        </UiButton>
      </form>
      {picking && (
        <div className="browser-picker-hint">
          点击元素后就地标注，再添加到会话 · Esc 取消
        </div>
      )}
      <div ref={host} className="browser-surface">
        {pixelMirror && current && <img ref={mirrorImage} className="browser-pixel-mirror" alt="网页实时镜像" draggable={false} />}
        {!current && (
          <div className={`browser-start-page ${showAllSites ? "expanded" : ""}`}>
            {startTools}
            {recentSites.length > 0 && (
              <section className={`browser-recent ${showAllSites ? "expanded" : ""}`} aria-label="最近打开的网站">
                <div className="browser-recent-title">最近打开</div>
                <div className="browser-recent-list">{(showAllSites ? recentSites : recentSites.slice(0, 5)).map((site) => (
                  <UiButton key={site.url} onClick={() => void navigate(site.url)}>
                    <Globe size={14} />
                    <span><b>{site.title}</b><small>{site.url}</small></span>
                  </UiButton>
                ))}</div>
                {recentSites.length > 5 && <UiButton className="browser-recent-toggle" aria-expanded={showAllSites} onClick={()=>setShowAllSites(value=>!value)}>{showAllSites ? "收起" : `展开其余 ${recentSites.length - 5} 个网站`}</UiButton>}
              </section>
            )}
          </div>
        )}
        {current && !desktop && (
          <iframe
            key={revision}
            src={current}
            title="工作区浏览器"
            sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
            referrerPolicy="no-referrer"
          />
        )}
      </div>
    </div>
  );
}
