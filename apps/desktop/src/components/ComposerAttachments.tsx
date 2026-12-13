import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@lumo/ui";
import { open } from "@tauri-apps/plugin-dialog";
import { FileText, Loader2, X } from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import type { Attachment } from "../lib/types";
import type { RichEditorHandle } from "./RichEditor";
import { ImagePreviewDialog } from "./ImagePreviewDialog";

export function useComposerAttachments(
  sessionId: string | undefined,
  editor: RefObject<RichEditorHandle | null>,
  notify: (message: string) => void,
) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pending, setPending] = useState(0);
  const queue = useRef(Promise.resolve());
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;

  const addAttachments = (inputs: (File | string)[]) => {
    setPending((count) => count + 1);
    queue.current = queue.current.then(async () => {
      try {
        const loaded: Attachment[] = [];
        const directories = new Set<string>();
        for (const input of inputs) {
          if (typeof input === "string") {
            const entry = await call<{ path: string; directory: boolean }>(
              "inspect_attachment_path",
              { path: input },
            );
            if (entry.directory) directories.add(entry.path);
            else
              loaded.push(
                await call<Attachment>("import_attachment_path", { path: input, sessionId }),
              );
          } else {
            if (input.size > 20 * 1024 * 1024) throw new Error("单个附件不能超过 20 MB");
            const data = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result).split(",")[1]);
              reader.onerror = () => reject(new Error("无法读取文件"));
              reader.readAsDataURL(input);
            });
            loaded.push(
              await call<Attachment>("import_attachment", { name: input.name, data, sessionId }),
            );
          }
        }
        if (currentSession.current !== sessionId) {
          notify("已切换会话，请在目标会话重新添加文件");
          return;
        }
        for (const path of directories) {
          editor.current?.insertMention("directory:" + path, path.split(/[\\/]/).pop() || path);
        }
        setAttachments((previous) => {
          const merged = [...previous, ...loaded];
          if (
            merged.length > 12 ||
            merged.reduce((total, attachment) => total + attachment.size, 0) > 50 * 1024 * 1024
          ) {
            notify("每次最多 12 个附件，总大小不能超过 50 MB");
            return previous;
          }
          return merged;
        });
      } catch (error) {
        notify(errorText(error));
      } finally {
        setPending((count) => count - 1);
      }
    });
  };

  const pickFiles = async () => {
    try {
      const paths = await open({ title: "添加文件或图片", multiple: true, directory: false });
      if (paths) addAttachments(Array.isArray(paths) ? paths : [paths]);
    } catch (error) {
      notify(errorText(error));
    }
  };

  return { attachments, setAttachments, importing: pending > 0, addAttachments, pickFiles };
}

export function ComposerAttachments({
  attachments,
  importing,
  onRemove,
  sessionId,
}: {
  attachments: Attachment[];
  importing: boolean;
  onRemove: (id: string) => void;
  sessionId?: string;
}) {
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
            <ImagePreviewDialog
              name={attachment.name}
              sessionId={sessionId}
              openInSystem={
                desktop
                  ? () => call("open_preview_in_system", { cwd: "", path: attachment.path })
                  : undefined
              }
              trigger={
                <button
                  type="button"
                  className="composer-image-trigger"
                  aria-label={`预览 ${attachment.name}`}
                >
                  <img src={attachment.preview} alt="" />
                </button>
              }
            >
              <DraftImage attachment={attachment} />
            </ImagePreviewDialog>
          ) : (
            <>
              <FileText size={23} />
              <span>
                {attachment.name}
                <small>
                  {attachment.mime.startsWith("image/")
                    ? "图片"
                    : `${Math.ceil(attachment.size / 1024)} KB`}
                </small>
              </span>
            </>
          )}
          <Button
            className="icon-button"
            aria-label={`移除附件 ${attachment.name}`}
            title={`移除附件 ${attachment.name}`}
            onClick={() => onRemove(attachment.id)}
          >
            <X size={12} />
          </Button>
        </div>
      ))}
      {importing && (
        <span className="attachment-loading">
          <Loader2 className="spin" size={15} />
          正在添加…
        </span>
      )}
    </div>
  );
}

function DraftImage({ attachment }: { attachment: Attachment }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    let alive = true;
    let previewId = "";
    let objectUrl = "";
    const close = () => {
      if (previewId) void call("close_html_preview", { id: previewId }).catch(() => {});
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    const target = { cwd: "", path: attachment.path };
    async function load() {
      if (attachment.mime !== "image/svg+xml" && !/\.svg$/i.test(attachment.name)) {
        const source = await call<{ id: string; url: string }>("open_media_preview", target);
        previewId = source.id;
        if (alive) setUrl(source.url);
        else close();
        return;
      }
      const { data } = await call<{ data: string }>("read_preview_asset", target);
      if (!alive) return;
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: "image/svg+xml" }));
      setUrl(objectUrl);
    }
    void load().catch(() => {});
    return () => {
      alive = false;
      close();
    };
  }, [attachment.path, attachment.mime, attachment.name]);
  return (
    <img
      crossOrigin="anonymous"
      src={url || attachment.preview}
      alt={attachment.name}
      data-thumbnail={!url || undefined}
      onError={() => {
        if (url) setUrl("");
      }}
    />
  );
}
