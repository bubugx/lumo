import { useConversationSource } from "../lib/conversation-source";
import { MarkdownImage } from "./MarkdownImage";
import { ToolIconButton } from "./Tooltip";
import { Maximize2 } from "lucide-react";
import { ImagePreviewDialog } from "./ImagePreviewDialog";
import { useHub } from "../lib/store";
import { ErrorState, MessageFeedback, Button as UiButton } from "@lumo/ui";
import { lazy, Suspense, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ConversationSessionScope } from "../lib/conversation-scope";
import ReactMarkdown from "react-markdown";
import { artifactUrlTransform } from "../lib/file-preview";
import remarkGfm from "remark-gfm";
import { call, desktop, errorText } from "../lib/bridge";
import { openArtifact, artifactPath, previewKind } from "../lib/file-preview";
import { openWorkspaceBrowser } from "../lib/browser-navigation";
import "../file-workbench.less";
const SpreadsheetPreview = lazy(() => import("./SpreadsheetPreview"));

function VideoPreview({
  url,
  openInSystem,
}: {
  url: string;
  openInSystem?: () => Promise<unknown>;
}) {
  const [failed, setFailed] = useState(false);
  if (failed)
    return (
      <ErrorState
        error="当前系统无法播放这个视频文件。"
        title="视频暂时无法预览"
        description="可以使用系统应用打开，或将视频导出为 MP4（H.264）后预览。"
      >
        <UiButton className="secondary" onClick={() => setFailed(false)}>
          重新加载
        </UiButton>
        {openInSystem && (
          <UiButton
            className="secondary"
            onClick={() =>
              void openInSystem().catch((reason) => useHub.getState().notify(errorText(reason)))
            }
          >
            使用系统应用打开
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
      onError={() => setFailed(true)}
    />
  );
}

function bytes(data: string) {
  const decoded = atob(data);
  const result = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index++) result[index] = decoded.charCodeAt(index);
  return result;
}
function mediaMime(path: string) {
  const ext = path.split(".").pop()?.toLowerCase() || "";
  return (
    (
      {
        svg: "image/svg+xml",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        png: "image/png",
        gif: "image/gif",
        webp: "image/webp",
        avif: "image/avif",
        bmp: "image/bmp",
        mp4: "video/mp4",
        webm: "video/webm",
        mov: "video/quicktime",
        mp3: "audio/mpeg",
        m4a: "audio/mp4",
        wav: "audio/wav",
        ogg: "audio/ogg",
      } as Record<string, string>
    )[ext] || "application/octet-stream"
  );
}
export function ArtifactLink({
  href = "",
  children,
}: {
  href?: string;
  children?: React.ReactNode;
}) {
  const sessionId = useContext(ConversationSessionScope);
  const path = artifactPath(href);
  return path ? (
    <a
      href="#"
      onClick={(e) => {
        e.preventDefault();
        const article = e.currentTarget.closest<HTMLElement>("article.message");
        const messageId = article?.dataset.messageId || article?.id.replace(/^message-/, "");
        openArtifact(path, false, sessionId, "user", undefined, messageId);
      }}
    >
      {children}
    </a>
  ) : (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      onClick={
        /^https?:\/\//i.test(href)
          ? (e) => {
              e.preventDefault();
              openWorkspaceBrowser(href, undefined, sessionId);
            }
          : undefined
      }
    >
      {children}
    </a>
  );
}
function ImagePreview({
  url,
  path,
  thumbnail,
  sessionId,
  openInSystem,
}: {
  url: string;
  path: string;
  thumbnail?: string;
  sessionId?: string;
  openInSystem?: () => Promise<unknown>;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const ready = !!url && loaded && !failed;
  const name = path.split(/[\\/]/).pop() || path;
  return (
    <div className="artifact-image">
      <div className="artifact-image-actions">
        <ImagePreviewDialog
          name={name}
          sessionId={sessionId}
          openInSystem={openInSystem}
          trigger={
            <ToolIconButton className="icon-button" disabled={!ready} tooltip="全屏查看图片">
              <Maximize2 size={15} aria-hidden="true" />
            </ToolIconButton>
          }
        >
          <img crossOrigin="anonymous" src={url} alt={name} draggable={false} />
        </ImagePreviewDialog>
      </div>
      <div className="artifact-image-stage">
        {thumbnail && !ready && <img src={thumbnail} alt="" />}
        {url && !failed && (
          <img
            crossOrigin="anonymous"
            src={url}
            alt={name}
            decoding="async"
            style={{ visibility: loaded ? "visible" : "hidden" }}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
        )}
        {!ready && (
          <span className="artifact-image-status" role="status">
            {failed ? "无法读取图片" : "正在加载图片…"}
          </span>
        )}
        {failed && <MessageFeedback>无法读取图片，请重新打开。</MessageFeedback>}
      </div>
    </div>
  );
}

function PDFPreview({ data, url }: { data?: Uint8Array; url?: string }) {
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
      const library = await import("pdfjs-dist");
      library.GlobalWorkerOptions.workerSrc = (
        await import("pdfjs-dist/build/pdf.worker.min.mjs?url")
      ).default;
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
      void loading?.destroy();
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
      sheet.setAttribute("aria-label", `PDF 第 ${page} 页`);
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
  return (
    <div className="pdf-preview">
      <div className="preview-pagination">
        <UiButton disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
          上一页
        </UiButton>
        <span>
          {page} / {count || "…"}
        </span>
        <UiButton disabled={page >= count} onClick={() => setPage((p) => p + 1)}>
          下一页
        </UiButton>
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <div className="pdf-page" ref={host} />
    </div>
  );
}
const previewContextMenuScript = `<style>
  ::selection { background: #e5e5e5; color: #242424; }
  ::highlight(lumo-file-reference) { background: #e5e5e5; color: #242424; }
</style><script>
  let lumoPointerSelection;
  const readLumoSelection = () => {
    const selection = window.getSelection();
    return selection?.rangeCount && !selection.isCollapsed
      ? { text: selection.toString(), range: selection.getRangeAt(0).cloneRange() }
      : undefined;
  };
  const clearLumoHighlight = () => CSS.highlights?.delete("lumo-file-reference");
  window.addEventListener("pointerdown", event => {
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
  window.addEventListener("message", event => {
    if (event.source === window.parent && event.data?.type === "lumo:clear-html-preview-selection")
      clearLumoHighlight();
  });
</script>`;

function HTMLPreview({
  cwd,
  path,
  content,
  fileReferenceEnabled,
  resolveResources = true,
}: {
  cwd: string;
  path: string;
  content: string;
  fileReferenceEnabled: boolean;
  resolveResources?: boolean;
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
        ? source.call<string>("portable_html", { path, content })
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
  }, [source?.call, path, content, resolveResources]);
  const localSite = desktop && (!!source || !!cwd || /^(?:[a-z]:[\\/]|\/)/i.test(path));
  const document = remoteHtml ?? content;
  const html = fileReferenceEnabled ? document + previewContextMenuScript : document;
  const [preview, setPreview] = useState<{ url: string; id: string }>(),
    [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!localSite || (source && remoteHtml === undefined)) return;
    let active = true,
      id = "";
    setPreview(undefined);
    setError("");
    const timeout = setTimeout(() => {
      active = false;
      setError("网页预览启动超时，请检查项目依赖后重试。也可以切换到代码继续查看。");
    }, 20000);
    void call<{ url: string; id: string }>("open_html_preview", {
      cwd,
      path,
      content: html,
      portable: !!source,
    })
      .then((value) => {
        if (!value?.id || !value?.url) throw Error("预览服务没有返回有效地址，请重试。");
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
  if (remoteError) return <ErrorState error={remoteError} title="无法加载网页预览" />;
  if (source && remoteHtml === undefined)
    return (
      <div className="tool-empty" role="status">
        正在加载网页预览…
      </div>
    );
  if (error)
    return (
      <ErrorState error={error} title="无法加载网页预览">
        <UiButton className="secondary" onClick={() => setAttempt((value) => value + 1)}>
          重新加载预览
        </UiButton>
      </ErrorState>
    );
  if (localSite && !preview)
    return (
      <div className="tool-empty" role="status">
        正在加载网页预览…
      </div>
    );
  return (
    <iframe
      className="artifact-html"
      title={path}
      // Each native preview owns a separate loopback origin. Preserve browser
      // storage/module semantics there; srcDoc remains an opaque sandbox.
      sandbox={localSite ? "allow-scripts allow-same-origin" : "allow-scripts"}
      referrerPolicy="no-referrer"
      {...(localSite
        ? { src: preview!.url }
        : {
            srcDoc: `<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src https: data: 'unsafe-inline' 'unsafe-eval';style-src https: data: 'unsafe-inline';img-src https: data: blob:;font-src https: data:;">${html}`,
          })}
    />
  );
}
export function ArtifactPreview({
  cwd,
  path,
  content,
  readAsset,
  openImage,
  openImageInSystem,
  imageSessionId,
  thumbnail,
  revision = 0,
  fileReferenceEnabled = false,
}: {
  cwd: string;
  path: string;
  content: string;
  readAsset?: () => Promise<{ data: string }>;
  openImage?: () => Promise<{ id: string; url: string }>;
  openImageInSystem?: () => Promise<unknown>;
  imageSessionId?: string;
  thumbnail?: string;
  revision?: number;
  fileReferenceEnabled?: boolean;
}) {
  const source = useConversationSource();
  const suppliedAsset = !!readAsset;
  const remoteAsset = useCallback(() => {
    if (!source) throw Error("文件来源已失效");
    return source.call<{ data: string }>("read_preview_asset", { cwd, path });
  }, [source?.call, cwd, path]);
  readAsset = readAsset || (source ? remoteAsset : undefined);
  const kind = previewKind(path);
  const [data, setData] = useState<Uint8Array>(),
    [url, setUrl] = useState(""),
    [error, setError] = useState("");
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true,
      objectURL = "";
    setData(undefined);
    setUrl("");
    setError("");
    if (["code", "markdown", "html", "unsupported"].includes(kind)) return;
    if (
      desktop &&
      (openImage ||
        (!readAsset && ["pdf", "audio", "video", "image"].includes(kind) && !/\.svg$/i.test(path)))
    ) {
      let id = "";
      const open = openImage
        ? openImage()
        : call<{ id: string; url: string }>("open_media_preview", { cwd, path });
      const close = (id: string) => void call("close_html_preview", { id }).catch(() => {});
      void open
        .then((value) => {
          id = value.id;
          if (active) setUrl(value.url);
          else close(id);
        })
        .catch((reason) => {
          if (active) setError(errorText(reason));
        });
      return () => {
        active = false;
        if (id) close(id);
      };
    }
    void (readAsset ? readAsset() : call<{ data: string }>("read_preview_asset", { cwd, path }))
      .then((value) => {
        if (!active) return;
        if (["image", "audio", "video"].includes(kind)) {
          objectURL = URL.createObjectURL(
            new Blob([bytes(value.data) as BlobPart], { type: mediaMime(path) }),
          );
          setUrl(objectURL);
        } else setData(bytes(value.data));
      })
      .catch((e) => active && setError(errorText(e)));
    return () => {
      active = false;
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [cwd, path, kind, readAsset, openImage, revision]);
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
      <ErrorState error={error} title="无法预览此文件">
        {!readAsset && desktop && (
          <UiButton
            onClick={() =>
              void call("open_preview_in_system", { cwd, path }).catch((reason) =>
                useHub.getState().notify(errorText(reason)),
              )
            }
          >
            使用系统应用打开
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
            img: ({ src, alt }) => (
              <MarkdownImage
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
      />
    );
  if (kind === "unsupported")
    return (
      <div className="tool-empty">
        此格式暂不支持内嵌预览。旧版 .ppt / .doc 请另存为 .pptx / .docx；旧版 .xls 请另存为 .xlsx
        后查看。
        {!readAsset && desktop && (
          <UiButton
            onClick={() =>
              void call("open_preview_in_system", { cwd, path }).catch((reason) =>
                useHub.getState().notify(errorText(reason)),
              )
            }
          >
            使用系统应用打开
          </UiButton>
        )}
      </div>
    );
  if (kind === "image")
    return (
      <ImagePreview
        key={JSON.stringify([path, url, revision])}
        url={url}
        path={path}
        thumbnail={thumbnail}
        sessionId={imageSessionId}
        openInSystem={
          desktop
            ? (openImageInSystem ??
              (!readAsset ? () => call("open_preview_in_system", { cwd, path }) : undefined))
            : undefined
        }
      />
    );
  if (!data && !url)
    return (
      <div className="tool-empty" role="status">
        正在加载文件预览…
      </div>
    );
  if (kind === "pdf") return <PDFPreview data={data} url={url || undefined} />;
  if (kind === "xlsx")
    return (
      <Suspense fallback={<div className="tool-empty">正在加载表格查看器…</div>}>
        <SpreadsheetPreview data={data!} />
      </Suspense>
    );
  if (kind === "video")
    return (
      <VideoPreview
        key={url}
        url={url}
        openInSystem={
          openImageInSystem ??
          (!readAsset && desktop ? () => call("open_preview_in_system", { cwd, path }) : undefined)
        }
      />
    );
  if (kind === "audio") return <audio className="artifact-media" src={url} controls />;
  return <div ref={host} className={`office-preview ${kind}`} />;
}
