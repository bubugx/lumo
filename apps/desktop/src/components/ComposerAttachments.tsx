import { t as translate } from "../lib/i18n";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
  type SetStateAction,
} from "react";
import { ComposerAttachmentList } from "@lumo/ui/composer";
import { open } from "@tauri-apps/plugin-dialog";
import { call, desktop, errorText } from "../lib/bridge";
import type { Attachment } from "../lib/types";
import type { RichEditorHandle } from "./RichEditor";
import { ImagePreviewDialog } from "./ImagePreviewDialog";

const emptyAttachments: Attachment[] = [];

export function useComposerAttachments(
  scope: { sessionId?: string; draftKey: string } | undefined,
  editor: RefObject<RichEditorHandle | null>,
  notify: (message: string) => void,
  options?: {
    value: Attachment[];
    onChange: (attachments: Attachment[]) => void;
    importFile?: (input: File | string) => Promise<Attachment>;
  },
) {
  const { sessionId, draftKey = "" } = scope ?? {};
  const [drafts, setDrafts] = useState(() => new Map<string, Attachment[]>());
  const draftFiles = useRef(drafts);
  const attachments = options?.value ?? drafts.get(draftKey) ?? emptyAttachments;
  const current = useRef({ attachments, options });
  current.current = { attachments, options };
  const setAttachments = useCallback(
    (update: SetStateAction<Attachment[]>, key = draftKey) => {
      const controlled = current.current.options;
      const previous = controlled
        ? current.current.attachments
        : (draftFiles.current.get(key) ?? emptyAttachments);
      const next = typeof update === "function" ? update(previous) : update;
      if (next === previous) return;
      if (controlled) {
        current.current.attachments = next;
        controlled.onChange(next);
        return;
      }
      const updated = new Map(draftFiles.current);
      if (next.length) updated.set(key, next);
      else updated.delete(key);
      draftFiles.current = updated;
      setDrafts(updated);
    },
    [draftKey],
  );
  const moveDraftAttachments = (key: string) => {
    const files = draftFiles.current.get(draftKey);
    if (!files?.length) return;
    setAttachments(files, key);
    setAttachments(emptyAttachments);
  };
  const [pending, setPending] = useState(0);
  const queue = useRef(Promise.resolve());
  const currentDraft = useRef(draftKey);
  currentDraft.current = draftKey;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const addAttachments = (inputs: (File | string)[]) => {
    if (!alive.current || !inputs.length) return;
    const importFile = options?.importFile;
    setPending((count) => count + 1);
    queue.current = queue.current.then(async () => {
      try {
        const loaded: Attachment[] = [];
        const directories = new Set<string>();
        for (const input of inputs) {
          if (importFile) loaded.push(await importFile(input));
          else if (typeof input === "string") {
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
            if (input.size > 20 * 1024 * 1024)
              throw new Error(
                translate("单个附件不能超过 20 MB", "Each attachment cannot exceed 20 MB."),
              );
            const data = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result).split(",")[1]);
              reader.onerror = () =>
                reject(new Error(translate("无法读取文件", "Could not read file")));
              reader.readAsDataURL(input);
            });
            loaded.push(
              await call<Attachment>("import_attachment", { name: input.name, data, sessionId }),
            );
          }
        }
        if (!alive.current) return;
        if (currentDraft.current !== draftKey) {
          notify(
            translate(
              "已切换会话，请在目标会话重新添加文件",
              "Toggled session. Please add a new file to the target session",
            ),
          );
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
            notify(
              translate(
                "每次最多 12 个附件，总大小不能超过 50 MB",
                "Up to 12 attachments at each time, not more than 50 MB",
              ),
            );
            return previous;
          }
          return merged;
        });
      } catch (error) {
        if (alive.current) notify(errorText(error));
      } finally {
        if (alive.current) setPending((count) => count - 1);
      }
    });
  };

  const pickFiles = async () => {
    try {
      const paths = await open({
        title: translate("添加文件或图片", "Add files or images"),
        multiple: true,
        directory: false,
      });
      if (paths) addAttachments(Array.isArray(paths) ? paths : [paths]);
    } catch (error) {
      notify(errorText(error));
    }
  };

  return {
    attachments,
    setAttachments,
    moveDraftAttachments,
    importing: pending > 0,
    addAttachments,
    pickFiles,
  };
}

export function ComposerAttachments({
  attachments,
  importing,
  onRemove,
  sessionId,
  disabled = false,
}: {
  attachments: Attachment[];
  importing: boolean;
  onRemove: (id: string) => void;
  sessionId?: string;
  disabled?: boolean;
}) {
  return (
    <ComposerAttachmentList
      attachments={attachments}
      importing={importing}
      onRemove={disabled ? undefined : onRemove}
      renderImage={(attachment) => (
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
              aria-label={translate("预览 {0}", "Preview {0}", attachment.name)}
            >
              <img src={attachment.preview} alt="" />
            </button>
          }
        >
          <DraftImage attachment={attachment} />
        </ImagePreviewDialog>
      )}
    />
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
