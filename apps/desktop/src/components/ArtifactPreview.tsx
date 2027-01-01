import { getLocale, t as translate } from "../lib/i18n";
import { useConversationSource } from "../lib/conversation-source";
import { MarkdownImage } from "./MarkdownImage";
import { ToolIconButton } from "./Tooltip";
import { MousePointer2 } from "lucide-react";
import { ArtifactImagePreview } from "./ArtifactImagePreview";
import { useArtifactMedia } from "../lib/use-artifact-media";
import type { PreviewProgress, PreviewTransfer } from "../lib/remote-preview";
import { useHub } from "../lib/store";
import { ErrorState, Button as UiButton } from "@lumo/ui";
import { isMermaid } from "@lumo/protocol/mermaid";
import { MermaidDiagram } from "./MermaidDiagram";
import { readMarkdownCode } from "@lumo/markdown/render";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { ConversationSessionScope } from "../lib/conversation-scope";
import ReactMarkdown from "react-markdown";
import { artifactUrlTransform } from "../lib/file-preview";
import { FileTypeIcon } from "./FileTypeIcon";
import remarkGfm from "remark-gfm";
import { call, desktop, errorText } from "../lib/bridge";
import {
  openArtifact,
  artifactPath,
  previewKind,
  isDelimitedSpreadsheet,
} from "../lib/file-preview";
import { openWorkspaceBrowser } from "../lib/browser-navigation";
import "../file-workbench.less";
const SpreadsheetPreview = lazy(() => import("./SpreadsheetPreview"));

function MarkdownArtifactCodeBlock({ children, className }: ComponentProps<"pre">) {
  const { source, language } = readMarkdownCode(children);
  if (source !== undefined && isMermaid(source, language))
    return <MermaidDiagram source={source.trimEnd()} />;
  return <pre className={className}>{children}</pre>;
}

function RemotePreviewProgress({ received, total }: PreviewProgress) {
  const units = total >= 1024 * 1024 ? 1024 * 1024 : 1024;
  const unit = units === 1024 ? "KiB" : "MiB";
  const format = (value: number) =>
    (value / units).toLocaleString(getLocale(), {
      maximumFractionDigits: 1,
    });
  return (
    <div className="tool-empty remote-preview-progress">
      <p role="status">
        {translate("正在从远程电脑加载文件…", "Loading files from remote computer...")}
      </p>
      <progress
        aria-label={translate("远程文件加载进度", "Remote file loading progress")}
        max={total || 1}
        value={total ? received : undefined}
      />
      {!!total && (
        <p className="remote-preview-size">
          {format(received)} / {format(total)} {unit} · {Math.floor((received / total) * 100)}%
        </p>
      )}
    </div>
  );
}

function VideoPreview({
  url,
  openInSystem,
}: {
  url: string;
  openInSystem?: () => Promise<unknown>;
}) {
  const [failed, setFailed] = useState(false);
  const [errorCode, setErrorCode] = useState<number>();
  if (failed)
    return (
      <ErrorState
        error={translate(
          "当前系统无法播放这个视频文件。",
          "This system cannot play this video file.",
        )}
        title={translate("视频暂时无法预览", "Video preview temporarily unavailable")}
        description={
          errorCode === 4
            ? translate(
                "当前 WebView 不支持这个文件的编码（WebM 常见为 VP9/Opus）。可以使用系统应用打开，或导出为 MP4（H.264）后预览。",
                "The current WebView does not support this file's encoding (commonly VP9/Opus in WebM). It can be opened using a system application or exported as MP4 (H.264) for preview.",
              )
            : translate(
                "可以使用系统应用打开，或将视频导出为 MP4（H.264）后预览。",
                "You can use the system application to open it. Or, after exporting the video as MP4 (H.264), you can preview it.",
              )
        }
      >
        <UiButton
          className="secondary"
          onClick={() => {
            setErrorCode(undefined);
            setFailed(false);
          }}
        >
          {translate("重新加载", "Reload")}
        </UiButton>
        {openInSystem && (
          <UiButton
            className="secondary"
            onClick={() =>
              void openInSystem().catch((reason) => useHub.getState().notify(errorText(reason)))
            }
          >
            {translate("使用系统应用打开", "Open using system application")}
          </UiButton>
        )}
      </ErrorState>
    );
  return (
    <video
      className="artifact-media"
      src={url}
      controls
      playsInline
      preload="metadata"
      onError={(event) => {
        setErrorCode(event.currentTarget.error?.code);
        setFailed(true);
      }}
    />
  );
}

export function ArtifactLink({
  href = "",
  children,
  showFileIcon = false,
}: {
  href?: string;
  children?: React.ReactNode;
  showFileIcon?: boolean;
}) {
  const sessionId = useContext(ConversationSessionScope);
  const path = href.startsWith("//") ? null : artifactPath(href);
  return path ? (
    <a
      href="#"
      data-message-file={path}
      className={showFileIcon ? "message-file-link" : undefined}
      onClick={(e) => {
        e.preventDefault();
        const article = e.currentTarget.closest<HTMLElement>("article.message");
        const messageId = article?.dataset.messageId || article?.id.replace(/^message-/, "");
        openArtifact(path, false, sessionId, "user", undefined, messageId);
      }}
    >
      {showFileIcon && <FileTypeIcon path={path} size={14} />}
      {children}
    </a>
  ) : (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={
        /^(https?:\/\/|\/\/)/i.test(href)
          ? (e) => {
              e.preventDefault();
              openWorkspaceBrowser(e.currentTarget.href, undefined, sessionId);
            }
          : undefined
      }
    >
      {children}
    </a>
  );
}
export function PDFPreview({
  data,
  url,
  openInSystem,
}: {
  data?: Uint8Array;
  url?: string;
  openInSystem?: () => Promise<unknown>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(1),
    [count, setCount] = useState(0),
    [error, setError] = useState("");
  const pdf = useRef<import("pdfjs-dist").PDFDocumentProxy | undefined>(undefined);
  const textLayerClass = useRef<typeof import("pdfjs-dist").TextLayer>(undefined);
  const [ready, setReady] = useState(0);
  useEffect(() => {
    let active = true;
    let loading: import("pdfjs-dist").PDFDocumentLoadingTask | undefined;
    void (async () => {
      // The generic build requires iterator helpers older desktop WebKit lacks.
      const library = await import("pdfjs-dist/legacy/build/pdf.mjs");
      library.GlobalWorkerOptions.workerSrc = (
        await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")
      ).default;
      if (!active) return;
      loading = library.getDocument(
        url
          ? { url, disableStream: true, disableAutoFetch: true, rangeChunkSize: 256 * 1024 }
          : { data: data!.slice() },
      );
      const document = await loading.promise;
      if (!active) return;
      pdf.current = document;
      textLayerClass.current = library.TextLayer;
      setCount(document.numPages);
      setPage(1);
      setReady((r) => r + 1);
    })().catch((e) => active && setError(errorText(e)));
    return () => {
      active = false;
      pdf.current = undefined;
      void loading?.destroy().catch(() => {});
    };
  }, [data, url]);
  useEffect(() => {
    if (!host.current || !pdf.current) return;
    let active = true;
    let generation = 0;
    let task: import("pdfjs-dist").RenderTask | undefined;
    let textLayer: import("pdfjs-dist").TextLayer | undefined;
    const render = async () => {
      const version = ++generation;
      task?.cancel();
      textLayer?.cancel();
      const pdfDocument = pdf.current;
      const TextLayer = textLayerClass.current;
      if (!pdfDocument || !host.current || !TextLayer) return;
      const source = await pdfDocument.getPage(page);
      if (!active || generation !== version || !host.current) return;
      const width = host.current.clientWidth - 24;
      if (width <= 0) return;
      const scale = Math.min(2, devicePixelRatio || 1);
      const pageScale = width / source.getViewport({ scale: 1 }).width;
      const viewport = source.getViewport({ scale: pageScale });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width * scale;
      canvas.height = viewport.height * scale;
      const sheet = document.createElement("div");
      sheet.className = "pdf-sheet";
      sheet.style.width = `${viewport.width}px`;
      sheet.style.height = `${viewport.height}px`;
      sheet.style.setProperty("--total-scale-factor", String(viewport.scale * viewport.userUnit));
      const text = document.createElement("div");
      text.className = "pdf-text-layer";
      canvas.setAttribute("aria-hidden", "true");
      sheet.setAttribute("aria-label", translate("PDF 第 {0} 页", "PDF Page {0}", page));
      sheet.append(canvas, text);
      host.current.replaceChildren(sheet);
      task = source.render({ canvas, viewport, transform: [scale, 0, 0, scale, 0, 0] });
      textLayer = new TextLayer({
        container: text,
        viewport,
        textContentSource: source.streamTextContent(),
      });
      // A document with unreadable text still has a usable visual preview.
      void textLayer.render().catch(() => {});
      await task.promise;
    };
    let width = host.current.clientWidth;
    const run = () =>
      void render().catch((e) => {
        if (active && e.name !== "RenderingCancelledException") setError(errorText(e));
      });
    const resize = new ResizeObserver(() => {
      const nextWidth = host.current?.clientWidth;
      if (nextWidth === undefined || nextWidth === width) return;
      width = nextWidth;
      run();
    });
    resize.observe(host.current);
    run();
    return () => {
      active = false;
      resize.disconnect();
      task?.cancel();
      textLayer?.cancel();
    };
  }, [ready, page]);
  if (error)
    return (
      <ErrorState error={error} title={translate("无法预览 PDF", "Unable to preview PDF")}>
        {openInSystem && (
          <UiButton
            onClick={() =>
              void openInSystem().catch((reason) => useHub.getState().notify(errorText(reason)))
            }
          >
            {translate("使用系统应用打开", "Open using system application")}
          </UiButton>
        )}
      </ErrorState>
    );
  return (
    <div className="pdf-preview">
      <div className="preview-pagination">
        <UiButton disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
          {translate("上一页", "Previous Page")}
        </UiButton>
        <span>
          {page} / {count || "…"}
        </span>
        <UiButton disabled={page >= count} onClick={() => setPage((p) => p + 1)}>
          {translate("下一页", "Next page")}
        </UiButton>
      </div>
      {!count && (
        <div className="tool-empty" role="status">
          {translate("正在加载 PDF…", "Loading PDF…")}
        </div>
      )}
      <div className="pdf-page" ref={host} />
    </div>
  );
}
const previewContextMenuScript = () => `<style>
  ::selection { background: #e5e5e5; color: #242424; }
  ::highlight(lumo-file-reference) { background: #e5e5e5; color: #242424; }
</style><script>
  let lumoPointerSelection, lumoPickerActive = false, lumoPickerTarget,
    lumoPickerBox, lumoPickerLabel, lumoPickerCard, lumoPickerInput, lumoPickerSelection;
  const readLumoSelection = () => {
    const selection = window.getSelection();
    return selection?.rangeCount && !selection.isCollapsed
      ? { text: selection.toString(), range: selection.getRangeAt(0).cloneRange() }
      : undefined;
  };
  const clearLumoHighlight = () => CSS.highlights?.delete("lumo-file-reference");
  const lumoSelector = (element) => {
    const parts = [];
    let current = element;
    while (current && current.nodeType === 1 && parts.length < 5) {
      let part = current.tagName.toLowerCase();
      if (current.id) {
        parts.unshift(part + "#" + CSS.escape(current.id));
        break;
      }
      const parent = current.parentElement;
      if (parent) {
        const siblings = [...parent.children].filter(node => node.tagName === current.tagName);
        if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
      }
      parts.unshift(part);
      current = parent;
    }
    return parts.join(" > ");
  };
  const lumoPickerPosition = () => {
    if (!lumoPickerActive || !lumoPickerTarget || !lumoPickerBox) return;
    const rect = lumoPickerTarget.getBoundingClientRect();
    Object.assign(lumoPickerBox.style, {
      left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px"
    });
    if (lumoPickerLabel) {
      lumoPickerLabel.textContent = lumoSelector(lumoPickerTarget) + " · " + Math.round(rect.width) + " × " + Math.round(rect.height);
      Object.assign(lumoPickerLabel.style, {
        left: Math.max(4, Math.min(rect.left, innerWidth - 240)) + "px",
        top: (rect.top > 30 ? rect.top - 27 : rect.bottom + 4) + "px"
      });
      lumoPickerLabel.style.display = lumoPickerCard ? "none" : "";
    }
    if (lumoPickerCard) {
      const height = lumoPickerCard.getBoundingClientRect().height;
      const top = rect.top >= height + 12 ? rect.top - height - 8 : rect.bottom + 8;
      Object.assign(lumoPickerCard.style, {
        left: Math.max(8, Math.min(rect.left, innerWidth - lumoPickerCard.offsetWidth - 8)) + "px",
        top: Math.max(8, Math.min(top, innerHeight - height - 8)) + "px"
      });
    }
  };
  const lumoPickerCancel = () => {
    lumoPickerSetActive(false);
    window.parent.postMessage({ type: "lumo:html-preview-node-cancelled" }, "*");
  };
  const lumoPickerSubmit = () => {
    if (!lumoPickerSelection) return;
    window.parent.postMessage({
      type: "lumo:html-preview-node-selected",
      ...lumoPickerSelection,
      annotation: (lumoPickerInput?.value || "").trim().slice(0, 4000)
    }, "*");
    lumoPickerSetActive(false);
  };
  const lumoPickerSetActive = (value) => {
    lumoPickerActive = !!value;
    if (!lumoPickerActive) {
      lumoPickerTarget = lumoPickerSelection = null;
      lumoPickerCard?.remove();
      lumoPickerBox?.remove();
      lumoPickerLabel?.remove();
      lumoPickerCard = lumoPickerBox = lumoPickerLabel = lumoPickerInput = null;
      return;
    }
    if (lumoPickerBox || !document.documentElement) return;
    lumoPickerBox = document.createElement("div");
    lumoPickerBox.style.cssText = "position:fixed;border:2px solid #6b8ee4;background:#799ce61a;border-radius:3px;pointer-events:none;z-index:2147483647;";
    lumoPickerLabel = document.createElement("div");
    lumoPickerLabel.style.cssText = "position:fixed;background:#4c6fae;color:white;padding:4px 7px;border-radius:4px;font:11px/1.4 -apple-system,sans-serif;max-width:340px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;pointer-events:none;z-index:2147483647;";
    document.documentElement.append(lumoPickerBox, lumoPickerLabel);
  };
  window.addEventListener("pointerdown", event => {
    if (lumoPickerActive && !event.composedPath().includes(lumoPickerCard)) return;
    lumoPointerSelection = event.button === 2 || (event.button === 0 && event.ctrlKey)
      ? readLumoSelection() : undefined;
  }, true);
  window.addEventListener("mousedown", event => {
    if (lumoPointerSelection && (event.button === 2 || (event.button === 0 && event.ctrlKey)))
      event.preventDefault();
  }, true);
  window.addEventListener("contextmenu", event => {
    if (!event.isTrusted || window.parent === window) return;
    event.preventDefault();
    const selected = lumoPointerSelection || readLumoSelection();
    clearLumoHighlight();
    if (selected && CSS.highlights && typeof Highlight !== "undefined")
      CSS.highlights.set("lumo-file-reference", new Highlight(selected.range));
    else if (selected && window.getSelection()?.isCollapsed)
      window.getSelection().addRange(selected.range);
    window.parent.postMessage({
      type: "lumo:html-preview-context-menu",
      x: event.clientX,
      y: event.clientY,
      selection: (selected?.text || "").slice(0, 50000)
    }, "*");
    lumoPointerSelection = undefined;
  });
  window.addEventListener("pointermove", event => {
    if (!lumoPickerActive || lumoPickerCard || !event.target || !(event.target instanceof Element)) return;
    if (event.composedPath().includes(lumoPickerBox) || event.composedPath().includes(lumoPickerLabel)) return;
    lumoPickerTarget = event.target;
    lumoPickerPosition();
  }, true);
  window.addEventListener("click", event => {
    if (!lumoPickerActive || !(event.target instanceof Element) || event.composedPath().includes(lumoPickerCard)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (lumoPickerSelection) return;
    const element = event.target;
    const rect = element.getBoundingClientRect();
    const copy = element.cloneNode(true);
    copy.querySelectorAll("script,style,input,textarea,select").forEach(node => node.remove());
    lumoPickerSelection = {
      url: location.href,
      title: document.title,
      selector: lumoSelector(element),
      tag: element.tagName.toLowerCase(),
      text: (element.matches("input,textarea,select") ? "" : copy.textContent || "").trim().slice(0, 1200),
      html: copy.outerHTML.slice(0, 5000),
      bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    };
    lumoPickerTarget = element;
    lumoPickerCard = document.createElement("div");
    lumoPickerCard.style.cssText = "position:fixed;width:min(350px,calc(100vw - 16px));background:#fff;color:#272727;border:1px solid #dedee4;border-radius:12px;padding:12px;box-shadow:0 5px 24px #0003;pointer-events:auto;z-index:2147483647;font:13px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;";
    const heading = document.createElement("div");
    heading.textContent = lumoPickerSelection.selector;
    heading.style.cssText = "font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:8px;";
    lumoPickerInput = document.createElement("textarea");
    lumoPickerInput.placeholder = ${JSON.stringify(translate("描述你希望如何修改这个元素…", "Describe how this element should change…"))};
    lumoPickerInput.setAttribute("aria-label", ${JSON.stringify(translate("节点标注内容", "Element annotation"))});
    lumoPickerInput.maxLength = 4000;
    lumoPickerInput.style.cssText = "width:100%;resize:vertical;min-height:68px;max-height:180px;padding:8px;background:#f6f6f8;color:inherit;border:1px solid #dedee4;border-radius:7px;font:inherit;outline:none;";
    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;justify-content:flex-end;gap:6px;margin-top:8px;";
    const button = (text, handler, primary) => {
      const item = document.createElement("button");
      item.type = "button";
      item.textContent = text;
      item.style.cssText = "border:0;border-radius:6px;padding:6px 9px;font:inherit;cursor:pointer;background:" + (primary ? "#6260b3;color:#fff" : "#eeeef2;color:#272727") + ";";
      item.onclick = handler;
      actions.append(item);
    };
    button(${JSON.stringify(translate("取消", "Cancel"))}, lumoPickerCancel);
    button(${JSON.stringify(translate("重新选择", "Select again"))}, () => {
      lumoPickerCard?.remove();
      lumoPickerCard = lumoPickerSelection = null;
      lumoPickerInput = null;
      lumoPickerPosition();
    });
    button(${JSON.stringify(translate("添加到会话", "Add to session"))}, lumoPickerSubmit, true);
    lumoPickerInput.addEventListener("keydown", event => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        lumoPickerSubmit();
      }
    });
    lumoPickerCard.append(heading, lumoPickerInput, actions);
    document.documentElement.append(lumoPickerCard);
    lumoPickerPosition();
    lumoPickerInput.focus();
  }, true);
  window.addEventListener("keydown", event => {
    if (lumoPickerActive && event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      lumoPickerCancel();
    }
  }, true);
  window.addEventListener("scroll", lumoPickerPosition, true);
  window.addEventListener("resize", lumoPickerPosition);
  window.addEventListener("message", event => {
    if (event.source !== window.parent) return;
    if (event.data?.type === "lumo:clear-html-preview-selection") clearLumoHighlight();
    if (event.data?.type === "lumo:html-preview-picker") lumoPickerSetActive(event.data.active);
  });
</script>`;

function HTMLPreview({
  cwd,
  path,
  content,
  fileReferenceEnabled,
  resolveResources = true,
  artifactMessageId,
}: {
  cwd: string;
  path: string;
  content: string;
  fileReferenceEnabled: boolean;
  resolveResources?: boolean;
  artifactMessageId?: string;
}) {
  const source = useConversationSource();
  const [remoteHtml, setRemoteHtml] = useState<string>();
  const [remoteError, setRemoteError] = useState("");
  useEffect(() => {
    if (!source) return;
    let active = true;
    setRemoteHtml(undefined);
    setRemoteError("");
    void (
      resolveResources
        ? source.call<string>("portable_html", { path, content, artifactMessageId })
        : Promise.resolve(content)
    ).then(
      (html) => {
        if (active) setRemoteHtml(html);
      },
      (error) => {
        if (active) setRemoteError(errorText(error));
      },
    );
    return () => {
      active = false;
    };
  }, [source?.call, path, content, resolveResources, artifactMessageId]);
  const localSite = desktop && (!!source || !!cwd || /^(?:[a-z]:[\\/]|\/)/i.test(path));
  const document = remoteHtml ?? content;
  const html = fileReferenceEnabled ? document + previewContextMenuScript() : document;
  const [preview, setPreview] = useState<{ url: string; id: string }>(),
    [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pickerActive, setPickerActive] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const sendPickerState = useCallback((active: boolean) => {
    const element = frame.current;
    if (!element?.contentWindow) return;
    const origin = element.hasAttribute("srcdoc") ? "null" : new URL(element.src).origin;
    element.contentWindow.postMessage(
      { type: "lumo:html-preview-picker", active },
      origin === "null" ? "*" : origin,
    );
  }, []);
  useEffect(() => {
    setPickerActive(false);
  }, [path, content]);
  useEffect(() => {
    if (!fileReferenceEnabled) return;
    const receive = (event: MessageEvent) => {
      const element = frame.current;
      if (!element || event.source !== element.contentWindow) return;
      const origin = element.hasAttribute("srcdoc") ? "null" : new URL(element.src).origin;
      if (event.origin !== origin) return;
      const data = event.data;
      if (data?.type === "lumo:html-preview-node-cancelled") {
        setPickerActive(false);
        return;
      }
      if (
        data?.type !== "lumo:html-preview-node-selected" ||
        typeof data.url !== "string" ||
        typeof data.title !== "string" ||
        typeof data.selector !== "string" ||
        typeof data.tag !== "string" ||
        typeof data.text !== "string" ||
        typeof data.html !== "string" ||
        !data.bounds ||
        !["x", "y", "width", "height"].every((key) => Number.isFinite(data.bounds[key]))
      )
        return;
      setPickerActive(false);
      window.dispatchEvent(
        new CustomEvent("lumo:browser-reference", {
          detail: {
            url: data.url.slice(0, 4096),
            title: data.title.slice(0, 512),
            selector: data.selector.slice(0, 1024),
            tag: data.tag.slice(0, 64),
            text: data.text.slice(0, 1200),
            html: data.html.slice(0, 5000),
            annotation: typeof data.annotation === "string" ? data.annotation.slice(0, 4000) : "",
            bounds: data.bounds,
          },
        }),
      );
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [fileReferenceEnabled]);
  useEffect(() => {
    if (pickerActive) sendPickerState(true);
  }, [pickerActive, sendPickerState, preview]);
  useEffect(() => {
    if (!localSite || (source && remoteHtml === undefined)) return;
    let active = true,
      id = "";
    setPreview(undefined);
    setError("");
    const timeout = setTimeout(() => {
      active = false;
      setError(
        translate(
          "网页预览启动超时，请检查项目依赖后重试。也可以切换到代码继续查看。",
          "The web preview timed out. Check project dependencies and try again, or switch to the code view.",
        ),
      );
    }, 20000);
    void call<{ url: string; id: string }>("open_html_preview", {
      cwd,
      path,
      content: html,
      portable: !!source,
    })
      .then((value) => {
        if (!value?.id || !value?.url)
          throw Error(
            translate(
              "预览服务没有返回有效地址，请重试。",
              "The preview service did not return a valid address, please try again.",
            ),
          );
        clearTimeout(timeout);
        id = value.id;
        if (active) setPreview(value);
        else void call("close_html_preview", { id }).catch(() => {});
      })
      .catch((e) => {
        clearTimeout(timeout);
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
      clearTimeout(timeout);
      if (id) void call("close_html_preview", { id }).catch(() => {});
    };
  }, [cwd, path, html, localSite, attempt, remoteHtml]);
  if (remoteError)
    return (
      <ErrorState
        error={remoteError}
        title={translate("无法加载网页预览", "Could not load page preview")}
      />
    );
  if (source && remoteHtml === undefined)
    return (
      <div className="tool-empty" role="status">
        {translate("正在加载网页预览…", "Loading page previews...")}
      </div>
    );
  if (error)
    return (
      <ErrorState
        error={error}
        title={translate("无法加载网页预览", "Could not load page preview")}
      >
        <UiButton className="secondary" onClick={() => setAttempt((value) => value + 1)}>
          {translate("重新加载预览", "Reload preview")}
        </UiButton>
      </ErrorState>
    );
  if (localSite && !preview)
    return (
      <div className="tool-empty" role="status">
        {translate("正在加载网页预览…", "Loading page previews...")}
      </div>
    );
  return (
    <div className="artifact-html-preview">
      {fileReferenceEnabled && (
        <div className="artifact-html-actions">
          <ToolIconButton
            className={"icon-button" + (pickerActive ? " selected" : "")}
            tooltip={
              pickerActive
                ? translate("取消选择网页节点", "Unselect Web Node")
                : translate(
                    "选择网页节点并添加到会话",
                    "Select a webpage node and add it to the session.",
                  )
            }
            aria-label={
              pickerActive
                ? translate("取消选择网页节点", "Unselect Web Node")
                : translate(
                    "选择网页节点并添加到会话",
                    "Select a webpage node and add it to the session.",
                  )
            }
            aria-pressed={pickerActive}
            onClick={() => {
              const next = !pickerActive;
              setPickerActive(next);
              sendPickerState(next);
            }}
          >
            <MousePointer2 size={14} aria-hidden="true" />
            <span>{translate("选择网页节点", "Select a web page node")}</span>
          </ToolIconButton>
          {pickerActive && (
            <span>
              {translate(
                "点击页面中的元素，再添加到会话",
                "Click on the elements in the page and add them to the session",
              )}
            </span>
          )}
        </div>
      )}
      <iframe
        ref={frame}
        className="artifact-html"
        title={path}
        // Each native preview owns a separate loopback origin. Preserve browser
        // storage/module semantics there; srcDoc remains an opaque sandbox.
        sandbox={localSite ? "allow-scripts allow-same-origin" : "allow-scripts"}
        referrerPolicy="no-referrer"
        onLoad={() => sendPickerState(pickerActive)}
        {...(localSite
          ? { src: preview!.url }
          : {
              srcDoc: `<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src https: data: 'unsafe-inline' 'unsafe-eval';style-src https: data: 'unsafe-inline';img-src https: data: blob:;font-src https: data:;">${html}`,
            })}
      />
    </div>
  );
}
export function ArtifactPreview({
  cwd,
  path,
  content,
  spreadsheetText,
  assetData,
  readAsset,
  openImage,
  openImageInSystem,
  imageSessionId,
  thumbnail,
  revision = 0,
  fileReferenceEnabled = false,
  artifactMessageId,
}: {
  cwd: string;
  path: string;
  content: string;
  spreadsheetText?: string;
  assetData?: Uint8Array;
  readAsset?: () => Promise<{ data: string }>;
  openImage?: () => Promise<{ id: string; url: string }>;
  openImageInSystem?: () => Promise<unknown>;
  imageSessionId?: string;
  thumbnail?: string;
  revision?: number;
  fileReferenceEnabled?: boolean;
  artifactMessageId?: string;
}) {
  const source = useConversationSource();
  const suppliedAsset = !!readAsset;
  const readRemote = useCallback(
    (transfer: PreviewTransfer) => {
      if (!source) throw Error(translate("文件来源已失效", "File source has expired"));
      return source.readPreview(path, transfer, artifactMessageId);
    },
    [source?.readPreview, path, artifactMessageId],
  );
  const remotePreview = !!source && !suppliedAsset && !openImage;
  const localFile = !source && !suppliedAsset;
  const kind = previewKind(path);
  const delimited = isDelimitedSpreadsheet(kind);
  const {
    data: fetchedData,
    url,
    error,
    progress,
    setError,
    retry,
  } = useArtifactMedia({
    cwd,
    path,
    readAsset,
    readPreview: remotePreview ? readRemote : undefined,
    openImage,
    revision,
    enabled: assetData === undefined && (!delimited || spreadsheetText === undefined),
  });
  const data = assetData ?? fetchedData;
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!data || !host.current || !["docx", "pptx"].includes(kind)) return;
    let active = true;
    const element = document.createElement("div");
    host.current.replaceChildren(element);
    let destroy: (() => void) | undefined;
    void (async () => {
      if (kind === "docx") {
        const [{ renderAsync }, { default: JSZip }] = await Promise.all([
          import("docx-preview"),
          import("jszip"),
        ]);
        // Some generated documents omit optional relationship parts. Normalize
        // these in memory so the renderer can still show their document body.
        const archive = await JSZip.loadAsync(data);
        const relationships =
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';
        let normalized = false;
        for (const part of ["_rels/.rels", "word/_rels/document.xml.rels"]) {
          if (!archive.file(part)) {
            archive.file(part, relationships);
            normalized = true;
          }
        }
        const source = normalized ? await archive.generateAsync({ type: "uint8array" }) : data;
        if (active)
          await renderAsync(source, element, undefined, {
            breakPages: true,
            ignoreWidth: true,
            ignoreHeight: true,
            renderAltChunks: false,
            useBase64URL: true,
          });
      } else {
        const { init } = await import("pptx-preview");
        if (!active) return;
        const width = Math.max(240, element.parentElement!.clientWidth - 24);
        const preview = init(element, {
          width,
          height: (width * 9) / 16,
          mode: "list",
        });
        destroy = () => preview.destroy();
        await preview.preview(
          data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
        );
      }
    })().catch((e) => active && setError(errorText(e)));
    return () => {
      active = false;
      destroy?.();
      element.remove();
    };
  }, [data, kind]);
  if (error)
    return (
      <ErrorState
        error={remotePreview ? "" : error}
        title={translate("无法预览此文件", "Unable to preview this file")}
        description={remotePreview ? error : undefined}
      >
        {(remotePreview || suppliedAsset) && (
          <UiButton className="secondary" onClick={retry}>
            {translate("重新加载", "Reload")}
          </UiButton>
        )}
        {localFile && !assetData && desktop && (
          <UiButton
            onClick={() =>
              void call("open_preview_in_system", { cwd, path }).catch((reason) =>
                useHub.getState().notify(errorText(reason)),
              )
            }
          >
            {translate("使用系统应用打开", "Open using system application")}
          </UiButton>
        )}
      </ErrorState>
    );
  if (kind === "markdown")
    return (
      <article className="artifact-markdown markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          urlTransform={artifactUrlTransform}
          components={{
            pre: MarkdownArtifactCodeBlock,
            img: ({ src, alt }) => (
              <MarkdownImage
                cwd={cwd}
                src={
                  src && artifactPath(src) && !/^(?:file:|[a-z]:[\\/]|\/)/i.test(src)
                    ? path.split("/").slice(0, -1).concat(src).join("/")
                    : src
                }
                alt={alt}
              />
            ),
            a: ({ href, children }) => (
              <ArtifactLink
                href={
                  href && artifactPath(href) && !/^(?:file:|[a-z]:[\\/]|\/)/i.test(href)
                    ? path.split("/").slice(0, -1).concat(href).join("/")
                    : href
                }
              >
                {children}
              </ArtifactLink>
            ),
          }}
          skipHtml
        >
          {content}
        </ReactMarkdown>
      </article>
    );
  if (kind === "html")
    return (
      <HTMLPreview
        key={revision}
        cwd={cwd}
        path={path}
        content={content}
        fileReferenceEnabled={fileReferenceEnabled}
        resolveResources={!suppliedAsset}
        artifactMessageId={artifactMessageId}
      />
    );
  if (kind === "unsupported")
    return (
      <div className="tool-empty">
        {translate(
          "此格式暂不支持内嵌预览。文档、演示文稿和表格可以分别另存为 .docx、.pptx 和 .xlsx 后查看。",
          "This format does not support embedding previews. Documents, presentations, and tables can be saved separately as .docx, .pptx, and .xlsx to view later.",
        )}
        {localFile && desktop && (
          <UiButton
            onClick={() =>
              void call("open_preview_in_system", { cwd, path }).catch((reason) =>
                useHub.getState().notify(errorText(reason)),
              )
            }
          >
            {translate("使用系统应用打开", "Open using system application")}
          </UiButton>
        )}
      </div>
    );
  if (progress && !data && !url && !(kind === "image" && thumbnail))
    return <RemotePreviewProgress {...progress} />;
  if (kind === "image")
    return (
      <ArtifactImagePreview
        cwd={cwd}
        revision={revision}
        key={JSON.stringify([path, url, revision])}
        url={url}
        path={path}
        thumbnail={thumbnail}
        sessionId={imageSessionId}
        openInSystem={
          desktop
            ? (openImageInSystem ??
              (localFile ? () => call("open_preview_in_system", { cwd, path }) : undefined))
            : undefined
        }
      />
    );
  const tableData = delimited ? (spreadsheetText ?? data) : data;
  if ((delimited || kind === "xlsx") && tableData !== undefined)
    return (
      <Suspense
        fallback={
          <div className="tool-empty">
            {translate("正在加载表格查看器…", "Loading table viewer…")}
          </div>
        }
      >
        <SpreadsheetPreview
          data={tableData}
          delimiter={kind === "tsv" ? "\t" : kind === "csv" ? "," : undefined}
          sheetName={path.split(/[\\/]/).at(-1)}
        />
      </Suspense>
    );
  if (!data && !url)
    return (
      <div className="tool-empty" role="status">
        {translate("正在加载文件预览…", "Loading file preview…")}
      </div>
    );
  if (kind === "pdf")
    return (
      <PDFPreview
        key={JSON.stringify([path, revision, url])}
        data={data}
        url={url || undefined}
        openInSystem={
          localFile && !assetData && desktop
            ? () => call("open_preview_in_system", { cwd, path })
            : undefined
        }
      />
    );
  if (kind === "video")
    return (
      <VideoPreview
        key={url}
        url={url}
        openInSystem={
          openImageInSystem ??
          (localFile && desktop ? () => call("open_preview_in_system", { cwd, path }) : undefined)
        }
      />
    );
  if (kind === "audio") return <audio className="artifact-media" src={url} controls />;
  return <div ref={host} className={`office-preview ${kind}`} />;
}
