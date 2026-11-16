import { Button as UiButton } from "@lumo/ui";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { artifactUrlTransform } from "../lib/file-preview";
import remarkGfm from "remark-gfm";
import { call, desktop, errorText } from "../lib/bridge";
import { openArtifact, artifactPath, previewKind } from "../lib/file-preview";
import { openWorkspaceBrowser } from "../lib/browser-navigation";
const SpreadsheetPreview = lazy(() => import("./SpreadsheetPreview"));

function bytes(data: string) {
  return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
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
  const path = artifactPath(href);
  return path ? (
    <a
      href="#"
      onClick={(e) => {
        e.preventDefault();
        openArtifact(path);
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
              openWorkspaceBrowser(href);
            }
          : undefined
      }
    >
      {children}
    </a>
  );
}
function PDFPreview({ data }: { data: Uint8Array }) {
  const host = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(1),
    [count, setCount] = useState(0),
    [error, setError] = useState("");
  const pdf = useRef<import("pdfjs-dist").PDFDocumentProxy | undefined>(
    undefined,
  );
  const [ready, setReady] = useState(0);
  useEffect(() => {
    let active = true;
    let loading: import("pdfjs-dist").PDFDocumentLoadingTask | undefined;
    void (async () => {
      const library = await import("pdfjs-dist");
      library.GlobalWorkerOptions.workerSrc = (
        await import("pdfjs-dist/build/pdf.worker.min.mjs?url")
      ).default;
      loading = library.getDocument({
        data: data.slice(),
      });
      const document = await loading.promise;
      if (!active) return;
      pdf.current = document;
      setCount(document.numPages);
      setPage(1);
      setReady((r) => r + 1);
    })().catch((e) => active && setError(errorText(e)));
    return () => {
      active = false;
      pdf.current = undefined;
      void loading?.destroy();
    };
  }, [data]);
  useEffect(() => {
    if (!host.current || !pdf.current) return;
    let active = true;
    let task: import("pdfjs-dist").RenderTask | undefined;
    const render = async () => {
      task?.cancel();
      const document = pdf.current;
      if (!document || !host.current) return;
      const source = await document.getPage(page);
      if (!active || !host.current) return;
      const width = Math.max(200, host.current.clientWidth - 24);
      const scale = Math.min(2, devicePixelRatio || 1);
      const viewport = source.getViewport({
        scale: (width / source.getViewport({ scale: 1 }).width) * scale,
      });
      const canvas = documentElementCanvas();
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.style.width = `${viewport.width / scale}px`;
      canvas.style.height = `${viewport.height / scale}px`;
      canvas.setAttribute("aria-label", `PDF 第 ${page} 页`);
      host.current.replaceChildren(canvas);
      task = source.render({ canvas, viewport });
      await task.promise;
    };
    const run = () =>
      void render().catch((e) => {
        if (active && e.name !== "RenderingCancelledException")
          setError(errorText(e));
      });
    const resize = new ResizeObserver(run);
    resize.observe(host.current);
    run();
    return () => {
      active = false;
      resize.disconnect();
      task?.cancel();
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
      {error && <p role="alert">{error}</p>}
      <div className="pdf-page" ref={host} />
    </div>
  );
}
function documentElementCanvas() {
  return document.createElement("canvas");
}
function HTMLPreview({
  cwd,
  path,
  content,
}: {
  cwd: string;
  path: string;
  content: string;
}) {
  const localSite = desktop && (!!cwd || /^(?:[a-z]:[\\/]|\/)/i.test(path));
  const [preview, setPreview] = useState<{ url: string; id: string }>(),
    [error, setError] = useState("");
  useEffect(() => {
    if (!localSite) return;
    let active = true,
      id = "";
    setPreview(undefined);
    setError("");
    void call<{ url: string; id: string }>("open_html_preview", {
      cwd,
      path,
      content,
    })
      .then((value) => {
        id = value.id;
        if (active) setPreview(value);
        else void call("close_html_preview", { id }).catch(() => {});
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
      if (id) void call("close_html_preview", { id }).catch(() => {});
    };
  }, [cwd, path, content, localSite]);
  if (error)
    return (
      <div className="tool-empty" role="alert">
        无法加载网页预览：{error}
      </div>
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
            srcDoc: `<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src https: 'unsafe-inline' 'unsafe-eval';style-src https: 'unsafe-inline';img-src https: data: blob:;font-src https: data:;">${content}`,
          })}
    />
  );
}
export function ArtifactPreview({
  cwd,
  path,
  content,
  readAsset,
}: {
  cwd: string;
  path: string;
  content: string;
  readAsset?: () => Promise<{ data: string }>;
}) {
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
    void (
      readAsset
        ? readAsset()
        : call<{ data: string }>("read_preview_asset", { cwd, path })
    )
      .then((value) => {
        if (!active) return;
        const buffer = bytes(value.data);
        setData(buffer);
        if (["image", "audio", "video"].includes(kind)) {
          objectURL = URL.createObjectURL(
            new Blob([buffer as BlobPart], { type: mediaMime(path) }),
          );
          setUrl(objectURL);
        }
      })
      .catch((e) => active && setError(errorText(e)));
    return () => {
      active = false;
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [cwd, path, kind, readAsset]);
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
        const source = normalized
          ? await archive.generateAsync({ type: "uint8array" })
          : data;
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
          data.buffer.slice(
            data.byteOffset,
            data.byteOffset + data.byteLength,
          ) as ArrayBuffer,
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
      <div className="tool-empty" role="alert">
        无法预览此文件：{error}
      </div>
    );
  if (kind === "markdown")
    return (
      <article className="artifact-markdown markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          urlTransform={artifactUrlTransform}
          components={{
            a: ({ href, children }) => (
              <ArtifactLink
                href={
                  href && !/^(?:https?:|#)/.test(href)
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
    return <HTMLPreview cwd={cwd} path={path} content={content} />;
  if (kind === "unsupported")
    return (
      <div className="tool-empty">
        此格式暂不支持内嵌预览。旧版 .ppt / .doc 请另存为 .pptx / .docx；旧版
        .xls 请另存为 .xlsx 后查看。
      </div>
    );
  if (!data)
    return (
      <div className="tool-empty" role="status">
        正在加载文件预览…
      </div>
    );
  if (kind === "pdf") return <PDFPreview data={data} />;
  if (kind === "xlsx")
    return (
      <Suspense
        fallback={<div className="tool-empty">正在加载表格查看器…</div>}
      >
        <SpreadsheetPreview data={data} />
      </Suspense>
    );
  if (kind === "image")
    return (
      <div className="artifact-image">
        <img src={url} alt={path} />
      </div>
    );
  if (kind === "video")
    return <video className="artifact-media" src={url} controls />;
  if (kind === "audio")
    return <audio className="artifact-media" src={url} controls />;
  return <div ref={host} className={`office-preview ${kind}`} />;
}
