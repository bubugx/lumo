import {
  useCallback,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type SetStateAction,
} from "react";
import { ArrowUp, FileText, Loader2, Square, X } from "lucide-react";
import { Button } from "./index";
import { Modal } from "./dialog";
import { readComposerFile, validateComposerFiles, type ComposerFile } from "./composer-files";
export type { ComposerFile, ComposerWireFile } from "./composer-files";

/** Shared input surface; callers supply settings and execution policy. */
export function ComposerSurface({
  children,
  className = "",
  onFiles,
}: {
  children: ReactNode;
  className?: string;
  onFiles?: (files: File[]) => void;
}) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={`composer ${className}${dragging ? " is-file-drop" : ""}`}
      onDragOverCapture={
        onFiles
          ? (event) => {
              if (event.dataTransfer.types.includes("Files")) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
                setDragging(true);
              }
            }
          : undefined
      }
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDropCapture={
        onFiles
          ? (event) => {
              setDragging(false);
              const files = [...event.dataTransfer.files];
              if (files.length) {
                event.preventDefault();
                event.stopPropagation();
                onFiles(files);
              }
            }
          : undefined
      }
    >
      {dragging && <div className="composer-drop-hint">松开即可添加文件或图片</div>}
      {children}
    </div>
  );
}

export function ComposerSendButton({
  busy = false,
  ...props
}: ComponentProps<typeof Button> & { busy?: boolean }) {
  return (
    <Button
      type="button"
      className="send-button"
      title={busy ? "停止任务" : "发送任务"}
      aria-label={busy ? "停止任务" : "发送任务"}
      {...props}
    >
      {busy ? (
        <Square size={15} fill="currentColor" aria-hidden="true" />
      ) : (
        <ArrowUp size={19} aria-hidden="true" />
      )}
    </Button>
  );
}

type Attachment = { id: string; name: string; size: number; mime: string; preview?: string };
export function ComposerAttachmentList<T extends Attachment>({
  attachments,
  importing = false,
  onRemove,
  renderImage,
}: {
  attachments: T[];
  importing?: boolean;
  onRemove?: (id: string) => void;
  renderImage?: (attachment: T) => ReactNode;
}) {
  const [preview, setPreview] = useState<T | null>(null);
  if (!attachments.length && !importing) return null;
  return (
    <div className="composer-attachments">
      {attachments.map((attachment) => (
        <div
          key={attachment.id}
          className={`attachment-card ${attachment.preview ? "attachment-image" : ""}`}
          title={attachment.name}
        >
          {attachment.preview ? (
            renderImage ? (
              renderImage(attachment)
            ) : (
              <button
                type="button"
                className="composer-image-trigger"
                aria-label={`预览 ${attachment.name}`}
                onClick={() => setPreview(attachment)}
              >
                <img src={attachment.preview} alt="" />
              </button>
            )
          ) : (
            <>
              <FileText size={23} aria-hidden="true" />
              <span>
                {attachment.name}
                <small>{Math.ceil(attachment.size / 1024)} KB</small>
              </span>
            </>
          )}
          {onRemove && (
            <Button
              type="button"
              className="icon-button"
              aria-label={`移除附件 ${attachment.name}`}
              title={`移除附件 ${attachment.name}`}
              onClick={() => onRemove(attachment.id)}
            >
              <X size={12} aria-hidden="true" />
            </Button>
          )}
        </div>
      ))}
      {importing && (
        <span className="attachment-loading" role="status">
          <Loader2 className="spin" size={15} aria-hidden="true" />
          正在添加…
        </span>
      )}
      {preview && (
        <Modal
          title={preview.name}
          onClose={() => setPreview(null)}
          className="composer-image-dialog"
        >
          <img src={preview.preview} alt={preview.name} />
        </Modal>
      )}
    </div>
  );
}

/** Browser files stay in the draft until the caller accepts the send. */
export function useComposerFiles(
  onError: (message: string) => void,
  initialFiles: ComposerFile[] = [],
) {
  const [files, updateFiles] = useState<ComposerFile[]>(initialFiles);
  const currentFiles = useRef(files);
  const setFiles = useCallback((update: SetStateAction<ComposerFile[]>) => {
    currentFiles.current = typeof update === "function" ? update(currentFiles.current) : update;
    updateFiles(currentFiles.current);
  }, []);
  const [pending, setPending] = useState(0);
  const queue = useRef(Promise.resolve());
  const input = useRef<HTMLInputElement>(null);
  const addFiles = (added: File[]) => {
    if (!added.length) return;
    setPending((count) => count + 1);
    queue.current = queue.current.then(async () => {
      try {
        validateComposerFiles(added);
        const loaded = await Promise.all(added.map(readComposerFile));
        validateComposerFiles([...currentFiles.current, ...loaded]);
        setFiles([...currentFiles.current, ...loaded]);
      } catch (error) {
        onError(error instanceof Error ? error.message : String(error));
      } finally {
        setPending((count) => count - 1);
      }
    });
  };
  return {
    files,
    setFiles,
    importing: pending > 0,
    addFiles,
    pickFiles: () => input.current?.click(),
    fileInput: (
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="添加文件或图片"
        onChange={(event) => {
          addFiles([...(event.currentTarget.files || [])]);
          event.currentTarget.value = "";
        }}
      />
    ),
  };
}
