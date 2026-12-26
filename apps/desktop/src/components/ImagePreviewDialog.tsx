import { t as translate } from "../lib/i18n";
import { useConversationSource } from "../lib/conversation-source";
import { MessageFeedback } from "@lumo/ui";
import { ToolIconButton } from "./Tooltip";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
  type ReactElement,
  type ReactNode,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  Download,
  Eraser,
  ExternalLink,
  MessageSquarePlus,
  Minus,
  Pencil,
  Plus,
  Redo2,
  Scaling,
  Trash2,
  Undo2,
  WandSparkles,
  X,
} from "lucide-react";
import { useOverlayScope } from "../lib/overlay-scope";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { isTaskPreviewSession } from "../lib/task-artifact-preview";
import { attachVisualAnnotation, imageBlobData } from "../lib/visual-annotation";
import { copyImage } from "../lib/image-clipboard";
import { ImageAnnotationEditor } from "./ImageAnnotationEditor";
import { ImageCopyMenu } from "./ImageCopyMenu";
import { Popover } from "./Popover";
import {
  cropBetween,
  imageComments,
  imageEditsPng,
  imageEditSize,
  maxImagePixels,
  maxImageSide,
  paintImageStroke,
  renderImageEdits,
  type ImageAnnotation,
  type ImageCrop,
  type ImageEdit,
  type ImagePoint,
  type ImageSize,
} from "../lib/image-edits";
import "../image-viewer.less";

const scales = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const tools = () =>
  [
    ["draw", translate("标注", "Annotate"), Pencil],
    ["comment", translate("添加评论", "Add Comment"), MessageSquarePlus],
    ["background", translate("移除背景", "Remove Background"), WandSparkles],
    ["erase", translate("擦除", "Erase"), Eraser],
    ["resize", translate("调整大小", "Resize"), Scaling],
    ["crop", translate("裁切", "Crop"), Crop],
  ] as const;
type Tool = ReturnType<typeof tools>[number][0];
const fullCrop = { x: 0, y: 0, width: 1, height: 1 };
const noAnnotations: ImageAnnotation[] = [];
type ImageHistory = { edits: ImageEdit[]; cursor: number };

export type ImagePreviewItem = {
  id: string;
  name: string;
  openInSystem?: () => Promise<unknown>;
  children: ReactNode;
};

type ViewerProps = {
  imageId?: string;
  name: string;
  sessionId?: string;
  openInSystem?: () => Promise<unknown>;
  children: ReactNode;
  gallery?: ImagePreviewItem[];
  onOpenChange?: (open: boolean) => void;
};

export function ImagePreviewDialog(props: ViewerProps & { trigger: ReactElement }) {
  return <ScopedImagePreview key={useOverlayScope()} {...props} />;
}

function ScopedImagePreview({
  trigger,
  imageId,
  gallery,
  onOpenChange,
  ...viewer
}: ViewerProps & { trigger: ReactElement }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const histories = useRef(new Map<string, RefObject<ImageHistory>>());
  const current = gallery?.find((item) => item.id === (selected || imageId)) || {
    id: imageId || viewer.name,
    ...viewer,
  };
  const index = gallery?.findIndex((item) => item.id === current.id) ?? -1;
  let history = histories.current.get(current.id);
  if (!history) {
    history = { current: { edits: [], cursor: 0 } };
    histories.current.set(current.id, history);
  }
  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) {
      setSelected(undefined);
      histories.current.clear();
    }
    onOpenChange?.(next);
  }
  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade image-viewer-backdrop" />
        <ImageViewer
          key={current.id}
          name={current.name}
          sessionId={viewer.sessionId}
          openInSystem={current.openInSystem}
          historyStore={history}
          navigation={
            gallery && gallery.length > 1 && index >= 0
              ? {
                  index,
                  total: gallery.length,
                  select: (delta) => {
                    const next = gallery[index + delta];
                    if (next) setSelected(next.id);
                  },
                }
              : undefined
          }
          onClose={() => changeOpen(false)}
        >
          {current.children}
        </ImageViewer>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ImageViewer({
  name,
  sessionId,
  openInSystem,
  children,
  onClose,
  historyStore,
  navigation,
}: ViewerProps & {
  onClose: () => void;
  historyStore: RefObject<ImageHistory>;
  navigation?: { index: number; total: number; select: (delta: number) => void };
}) {
  const source = useConversationSource();
  const canAttachLocally = useHub(
    (state) =>
      !!sessionId &&
      (state.activeSession === sessionId ||
        (state.page === "inbox" && isTaskPreviewSession(sessionId))),
  );
  const canAttach =
    canAttachLocally ||
    (!!source && source.session.id === sessionId && source.online && !source.session.archivedAt);
  const dialog = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const annotationToolbar = useRef<HTMLDivElement>(null);
  const commentInput = useRef<HTMLTextAreaElement>(null);
  const center = useRef({ x: 0.5, y: 0.5 });
  const gesture = useRef<{
    id: number;
    kind: "erase" | "crop";
    points: ImagePoint[];
    thickness: number;
  }>(null);
  const [scale, setScale] = useState(1);
  const scaleRef = useRef(scale);
  const zoomAnchor = useRef<{ x: number; y: number; imageX: number; imageY: number } | undefined>(
    undefined,
  );
  const zoomRef = useRef<(next: number, anchor?: ImagePoint) => void>(() => {});
  const [bounds, setBounds] = useState<ImageSize>({ width: 0, height: 0 });
  const [image, setImage] = useState<HTMLImageElement>();
  const [tool, setTool] = useState<Tool>();
  const [history, setHistory] = useState(historyStore.current);
  const [crop, setCrop] = useState<ImageCrop>(fullCrop);
  const [dimensions, setDimensions] = useState({ width: "", height: "" });
  const [keepAspect, setKeepAspect] = useState(true);
  const [commentAt, setCommentAt] = useState<ImagePoint & { number?: number }>();
  const [comment, setComment] = useState("");
  const [tolerance, setTolerance] = useState(24);
  const [brush, setBrush] = useState(24);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const edits = useMemo(() => history.edits.slice(0, history.cursor), [history]);
  const lastEdit = edits.at(-1);
  const editingAnnotations = tool === "draw" && lastEdit?.kind === "annotations";
  const initialAnnotations = editingAnnotations ? lastEdit.items : noAnnotations;
  let baseEnd = edits.length;
  if (editingAnnotations) {
    while (edits[baseEnd - 1]?.kind === "annotations") baseEnd--;
  }
  const size =
    image && imageEditSize({ width: image.naturalWidth, height: image.naturalHeight }, edits);
  const fit = size ? Math.min(bounds.width / size.width, bounds.height / size.height) * scale : 0;
  const comments = imageComments(edits);
  const painted = !!image && (baseEnd > 0 || tool === "erase");
  const resized = { width: Number(dimensions.width), height: Number(dimensions.height) };
  const validResize =
    [resized.width, resized.height].every(
      (value) => Number.isInteger(value) && value > 0 && value <= maxImageSide,
    ) && resized.width * resized.height <= maxImagePixels;
  const canNavigate = !busy && !tool && !commentAt;

  useLayoutEffect(() => {
    historyStore.current = history;
  }, [history, historyStore]);

  useLayoutEffect(() => {
    const view = viewport.current!;
    const update = () => {
      const width = view.offsetWidth,
        height = view.offsetHeight;
      setBounds((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(view);
    update();
    const loaded = frame.current?.querySelector<HTMLImageElement>("img:not([data-thumbnail])");
    if (loaded?.complete && loaded.naturalWidth) setImage(loaded);
    return () => observer.disconnect();
  }, [tool]);

  useLayoutEffect(() => {
    const view = viewport.current;
    const anchor = zoomAnchor.current;
    if (view && frame.current && anchor) {
      zoomAnchor.current = undefined;
      const box = frame.current.getBoundingClientRect(),
        bounds = view.getBoundingClientRect();
      view.scrollLeft += box.left + box.width * anchor.imageX - bounds.left - anchor.x;
      view.scrollTop += box.top + box.height * anchor.imageY - bounds.top - anchor.y;
      return;
    }
    if (view)
      view.scrollTo(
        center.current.x * view.scrollWidth - view.clientWidth / 2,
        center.current.y * view.scrollHeight - view.clientHeight / 2,
      );
  }, [scale, fit, size?.width, size?.height]);

  useLayoutEffect(() => {
    if (!image || !painted || !canvas.current) return;
    try {
      renderImageEdits(image, edits.slice(0, baseEnd), canvas.current, true);
    } catch (reason) {
      setError(errorText(reason));
    }
  }, [image, painted, edits, baseEnd]);

  useLayoutEffect(() => {
    if (commentAt) commentInput.current?.focus({ preventScroll: true });
  }, [commentAt]);

  function zoom(next: number, anchor?: ImagePoint) {
    const bounded = Math.max(scales[0], Math.min(scales.at(-1)!, next));
    if (!Number.isFinite(bounded) || Math.abs(bounded - scaleRef.current) < 0.0001) return;
    const view = viewport.current;
    if (view?.scrollWidth && view.scrollHeight)
      center.current = {
        x: (view.scrollLeft + view.clientWidth / 2) / view.scrollWidth,
        y: (view.scrollTop + view.clientHeight / 2) / view.scrollHeight,
      };
    if (view && frame.current) {
      const rect = view.getBoundingClientRect(),
        image = frame.current.getBoundingClientRect();
      const point = anchor || {
        x: rect.left + view.clientWidth / 2,
        y: rect.top + view.clientHeight / 2,
      };
      if (image.width && image.height)
        zoomAnchor.current = {
          x: point.x - rect.left,
          y: point.y - rect.top,
          imageX: (point.x - image.left) / image.width,
          imageY: (point.y - image.top) / image.height,
        };
    }
    scaleRef.current = bounded;
    setScale(bounded);
  }
  zoomRef.current = zoom;
  useEffect(() => {
    const view = viewport.current;
    if (!view) return;
    let pinching = false,
      initial = 1;
    type PinchEvent = Event & { scale: number; clientX: number; clientY: number };
    const anchor = (event: PinchEvent) =>
      event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined;
    const start = (event: Event) => {
      event.preventDefault();
      pinching = true;
      initial = scaleRef.current;
    };
    const change = (event: Event) => {
      event.preventDefault();
      const pinch = event as PinchEvent;
      if (pinching && Number.isFinite(pinch.scale) && pinch.scale > 0)
        zoomRef.current(initial * pinch.scale, anchor(pinch));
    };
    const end = (event: Event) => {
      event.preventDefault();
      pinching = false;
    };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (!pinching)
        zoomRef.current(scaleRef.current * Math.exp(-event.deltaY * 0.01), {
          x: event.clientX,
          y: event.clientY,
        });
    };
    const cancel = () => {
      pinching = false;
    };
    view.addEventListener("wheel", wheel, { passive: false });
    view.addEventListener("gesturestart", start, { passive: false });
    view.addEventListener("gesturechange", change, { passive: false });
    view.addEventListener("gestureend", end, { passive: false });
    window.addEventListener("blur", cancel);
    return () => {
      view.removeEventListener("wheel", wheel);
      view.removeEventListener("gesturestart", start);
      view.removeEventListener("gesturechange", change);
      view.removeEventListener("gestureend", end);
      window.removeEventListener("blur", cancel);
    };
  }, []);
  function zoomStep(direction: number) {
    zoom(
      direction > 0
        ? (scales.find((value) => value > scale + 0.001) ?? scales.at(-1)!)
        : (scales.filter((value) => value < scale - 0.001).at(-1) ?? scales[0]),
    );
  }

  function selectTool(next?: Tool) {
    gesture.current = null;
    setTool(next);
    setError("");
    setCommentAt(undefined);
    setComment("");
    if (next === "crop") setCrop(fullCrop);
    if (next === "resize" && size)
      setDimensions({ width: String(size.width), height: String(size.height) });
  }

  function commit(edit: ImageEdit) {
    setError("");
    setHistory((previous) => ({
      edits: [...previous.edits.slice(0, previous.cursor), edit],
      cursor: previous.cursor + 1,
    }));
  }

  function stepHistory(delta: number) {
    selectTool();
    setHistory((previous) => ({
      ...previous,
      cursor: Math.max(0, Math.min(previous.edits.length, previous.cursor + delta)),
    }));
  }

  function pointAt(event: PointerEvent<HTMLDivElement>): ImagePoint {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  }

  function markPoint(point: ImagePoint) {
    if (tool === "comment") {
      setComment("");
      setCommentAt(point);
    }
    if (tool === "background") commit({ kind: "background", point, tolerance });
  }

  function addComment() {
    if (!commentAt || !comment.trim()) return;
    if (commentAt.number !== undefined) {
      if (comments.find((item) => item.number === commentAt.number)?.text !== comment.trim())
        commit({ kind: "comment-update", number: commentAt.number, text: comment.trim() });
    } else {
      const number =
        edits.reduce(
          (last, edit) => (edit.kind === "comment" ? Math.max(last, edit.number) : last),
          0,
        ) + 1;
      commit({
        kind: "comment",
        point: { x: commentAt.x, y: commentAt.y },
        number,
        text: comment.trim(),
      });
    }
    closeComment();
  }

  function closeComment() {
    setComment("");
    setCommentAt(undefined);
  }

  function editComment(item: (typeof comments)[number]) {
    selectTool("comment");
    setCommentAt({ ...item.point, number: item.number });
    setComment(item.text);
  }

  function commentEditor() {
    return (
      <form
        className="image-comment-editor"
        data-inline-image-editor
        onPointerDown={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          addComment();
        }}
      >
        <textarea
          ref={commentInput}
          aria-label={translate("图片评论", "Photo Comment")}
          placeholder={translate("写下这处评论…", "Write down this comment...")}
          rows={3}
          maxLength={500}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          required
        />
        <div className="image-comment-actions">
          {commentAt?.number !== undefined && (
            <ToolIconButton
              type="button"
              tooltip={translate("删除评论", "Delete Comment")}
              className="image-comment-delete"
              onClick={() => {
                commit({ kind: "comment-update", number: commentAt.number!, text: null });
                closeComment();
              }}
            >
              <Trash2 size={16} aria-hidden="true" />
            </ToolIconButton>
          )}
          <button type="button" className="image-comment-cancel" onClick={closeComment}>
            {translate("取消", "Cancel")}
          </button>
          <button type="submit" className="image-comment-save" disabled={!comment.trim()}>
            {translate("保存", "Save")}
          </button>
        </div>
      </form>
    );
  }

  const focusComment = (event: Event) => {
    event.preventDefault();
    commentInput.current?.focus({ preventScroll: true });
  };

  function startPointer(event: PointerEvent<HTMLDivElement>) {
    if (!tool || busy || event.button !== 0 || tool === "resize" || tool === "draw") return;
    event.preventDefault();
    const point = pointAt(event);
    if (tool === "comment" || tool === "background") {
      markPoint(point);
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const { clientWidth, clientHeight } = event.currentTarget;
    const thickness = brush / Math.min(clientWidth, clientHeight);
    gesture.current = { id: event.pointerId, kind: tool, points: [point], thickness };
    if (tool === "crop") setCrop(cropBetween(point, point));
  }

  function movePointer(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (active?.id !== event.pointerId) return;
    const point = pointAt(event);
    if (active.kind === "crop") {
      setCrop(cropBetween(active.points[0], point));
      return;
    }
    const last = active.points.at(-1)!;
    if (last.x === point.x && last.y === point.y) return;
    active.points.push(point);
    const context = canvas.current?.getContext("2d");
    if (context) paintImageStroke(context, [last, point], active.thickness, null);
  }

  function endPointer(event: PointerEvent<HTMLDivElement>, apply: boolean) {
    const active = gesture.current;
    if (active?.id !== event.pointerId) return;
    if (apply) movePointer(event);
    gesture.current = null;
    if (active.kind === "crop") {
      if (!apply) setCrop(fullCrop);
    } else if (apply) {
      commit({ kind: active.kind, points: active.points, thickness: active.thickness });
    } else {
      setHistory((previous) => ({ ...previous }));
    }
  }

  function updateDimension(axis: keyof ImageSize, value: string) {
    const other = axis === "width" ? "height" : "width";
    const linked =
      keepAspect && size && Number(value) > 0
        ? { [other]: String(Math.max(1, Math.round((Number(value) * size[other]) / size[axis]))) }
        : {};
    setDimensions((current) => ({ ...current, [axis]: value, ...linked }));
  }

  async function run(action: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function output(attach: boolean) {
    if (!image) return;
    void run(async () => {
      const blob = await imageEditsPng(image, edits);
      const filename =
        name.replace(/\.[^.]+$/, "") +
        (edits.length ? translate(" - 已编辑.png", " - Edited.png") : ".png");
      if (attach && sessionId) {
        const text = comments.map((item) => `${item.number}. ${item.text}`).join("\n");
        await attachVisualAnnotation(sessionId, filename, blob, text);
        onClose();
      } else if (desktop) {
        await call("export_image_copy", { name: filename, data: await imageBlobData(blob) });
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    });
  }

  const readPng = () =>
    image
      ? imageEditsPng(image, edits)
      : Promise.reject(Error(translate("图片尚未加载", "Image has not loaded")));

  return (
    <Dialog.Content
      ref={dialog}
      className="image-viewer"
      aria-describedby={undefined}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        dialog.current?.focus();
      }}
      onEscapeKeyDown={(event) => {
        if (event.target instanceof Element && event.target.closest("[data-inline-image-editor]")) {
          event.preventDefault();
          return;
        }
        if (busy || tool) {
          event.preventDefault();
          if (!busy) selectTool();
        }
      }}
      onKeyDown={(event) => {
        if (
          busy ||
          event.defaultPrevented ||
          tool === "draw" ||
          (event.target as Element).closest("input, textarea")
        )
          return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
          event.preventDefault();
          stepHistory(event.shiftKey ? 1 : -1);
        }
        if (
          navigation &&
          canNavigate &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.shiftKey &&
          !(event.target as Element).closest("[contenteditable='true'], [role='slider']") &&
          (event.key === "ArrowLeft" || event.key === "ArrowRight")
        ) {
          event.preventDefault();
          navigation.select(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <header className="image-viewer-header">
        <div className="image-viewer-title">
          <Dialog.Title>{name}</Dialog.Title>
          {navigation && (
            <span className="image-viewer-position" role="status" aria-live="polite">
              {navigation.index + 1} / {navigation.total}
            </span>
          )}
        </div>
        <div
          className="image-viewer-actions"
          role="group"
          aria-label={translate("图片操作", "Picture Operations")}
        >
          <ToolIconButton
            className="icon-button"
            tooltip={translate("缩小图片", "Zoom Out Pictures")}
            disabled={scale <= scales[0]}
            onClick={() => zoomStep(-1)}
          >
            <Minus size={16} aria-hidden="true" />
          </ToolIconButton>
          <ToolIconButton
            className="image-viewer-fit"
            tooltip={translate("适合窗口", "Fit Window")}
            onClick={() => zoom(1)}
          >
            {Math.abs(scale - 1) > 0.001
              ? `${Math.round(scale * 100)}%`
              : translate("适合窗口", "Fit Window")}
          </ToolIconButton>
          <ToolIconButton
            className="icon-button"
            tooltip={translate("放大图片", "Zoom In Pictures")}
            disabled={scale >= scales.at(-1)!}
            onClick={() => zoomStep(1)}
          >
            <Plus size={16} aria-hidden="true" />
          </ToolIconButton>
          {openInSystem && (
            <ToolIconButton
              className="image-viewer-open"
              tooltip={translate(
                "在系统图片查看器中打开原图",
                "ImagePreviewDialog · Open the original image in the system image viewer.",
              )}
              disabled={busy}
              onClick={() => void run(openInSystem)}
            >
              <ExternalLink size={16} aria-hidden="true" />
              <span>{translate("系统打开", "System Open")}</span>
            </ToolIconButton>
          )}
          <ToolIconButton
            className="icon-button"
            tooltip={translate("复制图片", "Copy Image")}
            disabled={busy || !image || tool === "draw"}
            onClick={() =>
              void run(async () => {
                await copyImage(readPng);
                useHub.getState().notify(translate("图片已复制", "Image copied"));
              })
            }
          >
            <Copy size={16} aria-hidden="true" />
          </ToolIconButton>
          <ToolIconButton
            className="icon-button"
            tooltip={translate("导出 PNG 副本", "Export PNG Copy")}
            disabled={busy || !image || tool === "draw"}
            onClick={() => output(false)}
          >
            <Download size={16} aria-hidden="true" />
          </ToolIconButton>
          <ToolIconButton
            className="icon-button"
            tooltip={translate("关闭图片预览", "Close image preview")}
            disabled={busy}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </ToolIconButton>
        </div>
      </header>
      <div
        className="image-viewer-surface"
        onClick={(event) => {
          if (
            !busy &&
            !edits.length &&
            !tool &&
            !(event.target as Element).closest(".image-viewer-frame, .image-viewer-navigation")
          )
            onClose();
        }}
      >
        {navigation &&
          ([-1, 1] as const).map((direction) => {
            const previous = direction === -1;
            const Icon = previous ? ChevronLeft : ChevronRight;
            return (
              <div
                key={direction}
                className={`image-viewer-navigation image-viewer-${previous ? "previous" : "next"}`}
              >
                <ToolIconButton
                  tooltip={
                    previous
                      ? translate("上一张图片", "Previous Image")
                      : translate("下一张图片", "Next Image")
                  }
                  tooltipSide={previous ? "right" : "left"}
                  aria-keyshortcuts={previous ? "ArrowLeft" : "ArrowRight"}
                  disabled={
                    !canNavigate ||
                    (previous ? navigation.index === 0 : navigation.index === navigation.total - 1)
                  }
                  onClick={() => navigation.select(direction)}
                >
                  <Icon size={24} strokeWidth={1.75} aria-hidden="true" />
                </ToolIconButton>
              </div>
            );
          })}
        <div
          ref={viewport}
          className="image-viewer-viewport"
          role="region"
          aria-label={translate("图片", "Image")}
          tabIndex={scale !== 1 ? 0 : undefined}
        >
          <div
            className="image-viewer-stage"
            style={
              size && fit > 0
                ? {
                    width: `max(100%, ${Math.round(size.width * fit)}px)`,
                    height: `max(100%, ${Math.round(size.height * fit)}px)`,
                  }
                : undefined
            }
          >
            <ImageCopyMenu
              readPng={readPng}
              disabled={busy || !image || !!tool}
              container={dialog.current}
            >
              <div
                ref={frame}
                className="image-viewer-frame"
                data-ready={(!!size && fit > 0) || undefined}
                data-tool={tool}
                data-painted={painted || undefined}
                style={
                  size && fit > 0
                    ? { width: size.width * fit, height: size.height * fit }
                    : undefined
                }
                onLoadCapture={(event) => {
                  if (
                    event.target instanceof HTMLImageElement &&
                    !event.target.hasAttribute("data-thumbnail") &&
                    event.target.naturalWidth
                  ) {
                    setImage(event.target);
                  }
                }}
                onErrorCapture={(event) => {
                  if (
                    event.target instanceof HTMLImageElement &&
                    !event.target.hasAttribute("data-thumbnail")
                  ) {
                    setImage(undefined);
                    setError(translate("无法读取图片", "Could not read image"));
                  }
                }}
                onPointerDown={startPointer}
                onPointerMove={movePointer}
                onPointerUp={(event) => endPointer(event, true)}
                onPointerCancel={(event) => endPointer(event, false)}
                onLostPointerCapture={(event) => endPointer(event, false)}
              >
                {children}
                {painted && (
                  <canvas
                    ref={canvas}
                    role="img"
                    aria-label={name + translate("编辑预览", "Edit Preview")}
                  />
                )}
                {tool === "draw" && size && annotationToolbar.current && (
                  <ImageAnnotationEditor
                    initialItems={initialAnnotations}
                    frameSize={{ width: size.width * fit, height: size.height * fit }}
                    toolbarHost={annotationToolbar.current}
                    onCancel={() => selectTool()}
                    onSave={(items) => {
                      if (items !== initialAnnotations) commit({ kind: "annotations", items });
                      selectTool();
                    }}
                  />
                )}
                {tool === "crop" && (
                  <div
                    className="image-viewer-crop"
                    style={{
                      left: `${crop.x * 100}%`,
                      top: `${crop.y * 100}%`,
                      width: `${crop.width * 100}%`,
                      height: `${crop.height * 100}%`,
                    }}
                  />
                )}
                {comments.map((item) => (
                  <Popover
                    key={item.number}
                    label={translate("评论 {0}", "Comment {0}", item.number)}
                    className="image-comment-popover"
                    side="right"
                    align="start"
                    open={commentAt?.number === item.number}
                    onOpenAutoFocus={focusComment}
                    onOpenChange={(open) => {
                      if (open) editComment(item);
                      else if (commentAt?.number === item.number) closeComment();
                    }}
                    trigger={
                      <button
                        type="button"
                        className="image-viewer-pin"
                        aria-label={translate("编辑评论 {0}", "Edit Comment {0}", item.number)}
                        data-comment-number={item.number}
                        disabled={busy || (!!tool && tool !== "comment")}
                        style={{
                          left: `clamp(13px, ${item.point.x * 100}%, calc(100% - 13px))`,
                          top: `clamp(13px, ${item.point.y * 100}%, calc(100% - 13px))`,
                        }}
                        onPointerDown={(event) => event.stopPropagation()}
                      >
                        {item.number}
                      </button>
                    }
                  >
                    {commentAt?.number === item.number && commentEditor()}
                  </Popover>
                ))}
                {tool === "comment" && commentAt && commentAt.number === undefined && (
                  <Popover
                    label={translate("添加图片评论", "Add Picture Comment")}
                    className="image-comment-popover"
                    side="right"
                    align="start"
                    open
                    onOpenChange={(open) => {
                      if (!open) closeComment();
                    }}
                    onOpenAutoFocus={focusComment}
                    trigger={
                      <button
                        type="button"
                        className="image-viewer-pin"
                        aria-label={translate("待添加的评论", "Comments to be added")}
                        style={{ left: `${commentAt.x * 100}%`, top: `${commentAt.y * 100}%` }}
                        onPointerDown={(event) => event.stopPropagation()}
                      >
                        +
                      </button>
                    }
                  >
                    {commentEditor()}
                  </Popover>
                )}
              </div>
            </ImageCopyMenu>
          </div>
        </div>
      </div>
      <footer className="image-viewer-footer">
        {error && <MessageFeedback>{error}</MessageFeedback>}
        <div ref={annotationToolbar} className="image-annotation-toolbar-host" />
        {tool && tool !== "draw" && tool !== "comment" && size && (
          <div className="image-viewer-options">
            {tool === "erase" && (
              <label>
                {translate("橡皮大小", "Rubber Size ")}{" "}
                <input
                  aria-label={translate("橡皮大小", "Rubber Size")}
                  type="range"
                  min={8}
                  max={80}
                  value={brush}
                  onChange={(event) => setBrush(Number(event.target.value))}
                />
              </label>
            )}
            {tool === "background" && (
              <>
                <span>
                  {translate(
                    "点击图片中要移除的背景色",
                    "ImagePreviewDialog · Click the background color you want to remove in the image.",
                  )}
                </span>
                <label>
                  {translate("容差", "Tolerance ")}{" "}
                  <input
                    aria-label={translate("背景色容差", "Background color tolerance")}
                    type="range"
                    min={0}
                    max={100}
                    value={tolerance}
                    onChange={(event) => setTolerance(Number(event.target.value))}
                  />
                </label>
                <button type="button" onClick={() => markPoint({ x: 0, y: 0 })}>
                  {translate("取左上角颜色", "Top Left Color")}
                </button>
              </>
            )}
            {tool === "resize" && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (validResize) {
                    commit({ kind: "resize", size: resized });
                    selectTool();
                  }
                }}
              >
                <label>
                  {translate("宽", "Width ")}{" "}
                  <input
                    type="number"
                    min={1}
                    max={maxImageSide}
                    value={dimensions.width}
                    onChange={(event) => updateDimension("width", event.target.value)}
                  />{" "}
                  px
                </label>
                <label>
                  {translate("高", "High ")}{" "}
                  <input
                    type="number"
                    min={1}
                    max={maxImageSide}
                    value={dimensions.height}
                    onChange={(event) => updateDimension("height", event.target.value)}
                  />{" "}
                  px
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={keepAspect}
                    onChange={(event) => setKeepAspect(event.target.checked)}
                  />
                  {translate("保持比例", "Maintain ratio")}
                </label>
                <button type="submit" disabled={!validResize}>
                  {translate("应用", "Apply")}
                </button>
                {!validResize && (
                  <small>
                    {translate(
                      "最长边 8192 px，总像素不超过 1678 万",
                      "Maximum margin 8192 px with a total pixel not exceeding 16.7 million",
                    )}
                  </small>
                )}
              </form>
            )}
            {tool === "crop" && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (crop.width > 0 && crop.height > 0) {
                    commit({ kind: "crop", area: crop });
                    selectTool();
                  }
                }}
              >
                <span>{translate("拖动选择裁切区域", "Drag Selection")}</span>
                <label>
                  {translate("宽", "Width ")}{" "}
                  <input
                    type="number"
                    min={1}
                    max={Math.floor(size.width * (1 - crop.x))}
                    value={Math.round(crop.width * size.width)}
                    onChange={(event) => {
                      const width = Math.min(
                        1 - crop.x,
                        Math.max(0, Number(event.target.value) / size.width),
                      );
                      setCrop((current) => ({ ...current, width }));
                    }}
                  />{" "}
                  px
                </label>
                <label>
                  {translate("高", "High ")}{" "}
                  <input
                    type="number"
                    min={1}
                    max={Math.floor(size.height * (1 - crop.y))}
                    value={Math.round(crop.height * size.height)}
                    onChange={(event) => {
                      const height = Math.min(
                        1 - crop.y,
                        Math.max(0, Number(event.target.value) / size.height),
                      );
                      setCrop((current) => ({ ...current, height }));
                    }}
                  />{" "}
                  px
                </label>
                <button
                  type="submit"
                  disabled={
                    !Math.round(crop.width * size.width) || !Math.round(crop.height * size.height)
                  }
                >
                  {translate("裁切", "Crop")}
                </button>
              </form>
            )}
            <button type="button" onClick={() => selectTool()}>
              {translate("完成", "Client Updates Completed")}
            </button>
          </div>
        )}
        {tool !== "draw" && (
          <div
            className="image-viewer-tools"
            role="group"
            aria-label={translate("编辑图片", "Edit Pictures")}
          >
            {tools().map(([id, label, Icon]) => (
              <ToolIconButton
                key={id}
                tooltip={label}
                tooltipSide="top"
                disabled={!image || busy}
                aria-pressed={tool === id}
                onClick={() => selectTool(tool === id ? undefined : id)}
              >
                <Icon size={17} aria-hidden="true" />
                <span>{label}</span>
              </ToolIconButton>
            ))}
            {(tool === "comment" || comments.length > 0) && (
              <span className="image-viewer-comment-count" role="status">
                {comments.length}
                {translate(" 条评论", " Commentary")}
              </span>
            )}
            <span className="image-viewer-divider" aria-hidden="true" />
            <ToolIconButton
              tooltip={translate("撤销", "Undo")}
              tooltipSide="top"
              disabled={!history.cursor || busy}
              onClick={() => stepHistory(-1)}
            >
              <Undo2 size={17} aria-hidden="true" />
            </ToolIconButton>
            <ToolIconButton
              tooltip={translate("重做", "Redo")}
              tooltipSide="top"
              disabled={history.cursor === history.edits.length || busy}
              onClick={() => stepHistory(1)}
            >
              <Redo2 size={17} aria-hidden="true" />
            </ToolIconButton>
            {desktop && canAttach && (
              <button
                type="button"
                className="image-viewer-attach"
                disabled={!image || busy || !edits.length}
                onClick={() => output(true)}
              >
                {translate("加入会话", "Add Session")}
              </button>
            )}
          </div>
        )}
      </footer>
    </Dialog.Content>
  );
}
