import { useEffect, useState } from "react";
import { call, desktop, errorText } from "./bridge";
import { previewKind } from "./file-preview";
import type { PreviewProgress, PreviewTransfer } from "./remote-preview";

export type ArtifactMediaOptions = {
  cwd: string;
  path: string;
  readAsset?: () => Promise<{ data: string }>;
  readPreview?: (transfer: PreviewTransfer) => Promise<Uint8Array>;
  openImage?: () => Promise<{ id: string; url: string }>;
  revision?: number;
  enabled?: boolean;
};

function bytes(data: string) {
  return Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
}

function mediaMime(path: string) {
  const extension = path.split(".").pop()?.toLowerCase() || "";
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
    )[extension] || "application/octet-stream"
  );
}

/** Share media lifetimes between the file pane and images opened in its gallery. */
export function useArtifactMedia({
  cwd,
  path,
  readAsset,
  readPreview,
  openImage,
  revision = 0,
  enabled = true,
}: ArtifactMediaOptions) {
  const kind = previewKind(path);
  const [data, setData] = useState<Uint8Array>();
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<PreviewProgress>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true,
      objectURL = "";
    setData(undefined);
    setUrl("");
    setError("");
    setProgress(undefined);
    if (!enabled || ["code", "markdown", "html", "unsupported"].includes(kind)) return;
    const display = (value: Uint8Array) => {
      if (!active) return;
      if (["image", "audio", "video"].includes(kind)) {
        objectURL = URL.createObjectURL(new Blob([value as BlobPart], { type: mediaMime(path) }));
        setUrl(objectURL);
      } else setData(value);
      setProgress(undefined);
    };
    if (readPreview) {
      const controller = new AbortController();
      setProgress({ received: 0, total: 0 });
      void readPreview({
        signal: controller.signal,
        onProgress: (value) => {
          if (active) setProgress(value);
        },
      })
        .then(display)
        .catch((reason) => {
          if (active) setError(errorText(reason));
        });
      return () => {
        active = false;
        controller.abort();
        if (objectURL) URL.revokeObjectURL(objectURL);
      };
    }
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
        if (active) display(bytes(value.data));
      })
      .catch((reason) => active && setError(errorText(reason)));
    return () => {
      active = false;
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [cwd, path, kind, readAsset, readPreview, openImage, revision, enabled, attempt]);
  return { data, url, error, progress, setError, retry: () => setAttempt((value) => value + 1) };
}
