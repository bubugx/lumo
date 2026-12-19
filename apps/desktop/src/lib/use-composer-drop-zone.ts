import { useEffect, useRef, useState, type RefObject, type DragEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { desktop, errorText } from "./bridge";

/** One drop path for local and remote conversations, including native WebView events. */
export function useComposerDropZone(
  surface: RefObject<HTMLElement | null>,
  options: {
    onFiles: (files: (File | string)[]) => void;
    onError: (message: string) => void;
    onFocus?: () => void;
    enabled?: boolean;
  },
) {
  const current = useRef(options);
  current.current = options;
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let cleanups: (() => void)[] = [];
    let lastDrop = "";
    const handle = (
      event: Parameters<Parameters<ReturnType<typeof getCurrentWindow>["onDragDropEvent"]>[0]>[0],
    ) => {
      if (disposed) return;
      if (event.payload.type === "leave") {
        setDragging(false);
        return;
      }
      const rect = surface.current?.getBoundingClientRect();
      const point = event.payload.position;
      const scale = /Mac/i.test(navigator.platform) ? 1 : window.devicePixelRatio;
      const inside =
        current.current.enabled !== false &&
        !!rect &&
        rect.width > 0 &&
        rect.height > 0 &&
        point.x / scale >= rect.left &&
        point.x / scale <= rect.right &&
        point.y / scale >= rect.top &&
        point.y / scale <= rect.bottom &&
        !!surface.current?.contains(document.elementFromPoint(point.x / scale, point.y / scale));
      setDragging(inside && event.payload.type !== "drop");
      if (!inside || event.payload.type !== "drop" || !event.payload.paths.length) return;
      const signature = event.payload.paths.join("\u001f");
      if (lastDrop === signature) return;
      lastDrop = signature;
      window.setTimeout(() => {
        if (lastDrop === signature) lastDrop = "";
      }, 400);
      current.current.onFiles(event.payload.paths);
      current.current.onFocus?.();
    };
    void Promise.allSettled([
      getCurrentWindow().onDragDropEvent(handle),
      getCurrentWebview().onDragDropEvent(handle),
    ]).then((results) => {
      for (const result of results) {
        if (result.status === "fulfilled") {
          if (disposed) result.value();
          else cleanups.push(result.value);
        } else if (!disposed)
          current.current.onError(`无法监听文件拖入：${errorText(result.reason)}`);
      }
    });
    return () => {
      disposed = true;
      cleanups.forEach((cleanup) => cleanup());
      cleanups = [];
    };
  }, [surface]);
  return {
    dragging,
    onDragOverCapture: (event: DragEvent<HTMLElement>) => {
      if (current.current.enabled !== false && event.dataTransfer.types.includes("Files")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    },
    onDropCapture: (event: DragEvent<HTMLElement>) => {
      setDragging(false);
      const files = [...event.dataTransfer.files];
      if (!files.length || current.current.enabled === false) return;
      event.preventDefault();
      event.stopPropagation();
      current.current.onFiles(files);
      current.current.onFocus?.();
    },
  };
}
