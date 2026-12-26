import { t as translate } from "../lib/i18n";
import { projectResourcePaths } from "../lib/projects";
import { useEffect, useRef, useState } from "react";
import { Button, message } from "@lumo/ui";
import { ComposerAttachmentList } from "@lumo/ui/composer";
import { readComposerFile, type ComposerFile } from "@lumo/ui/composer-files";
import { Paperclip } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { taskInboxWorkspaceIds, type TaskInboxDraft } from "@lumo/protocol/task-inbox";
import type { RemoteComposerCatalog } from "@lumo/protocol/remote-types";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { resourceMentions, type MentionCandidate } from "../lib/mention-suggestions";
import { computerReference } from "../lib/computer-identity";
import { computerRequest } from "../lib/computer-workspace";
import { uploadComputerFile } from "../lib/computer-conversation";
import type { Attachment } from "../lib/types";
import { RichEditor, type RichEditorHandle } from "./RichEditor";
import { ComposerSurface } from "./ComposerSurface";
import { ComposerAttachments, useComposerAttachments } from "./ComposerAttachments";

const emptyAttachments: Attachment[] = [];

/** A task keeps its references and imported files before an execution session exists. */
export function TaskInboxComposer({
  draft,
  disabled,
  computerId,
  onChange,
  onImportingChange,
}: {
  draft: TaskInboxDraft;
  disabled: boolean;
  computerId?: string;
  onChange: <K extends keyof TaskInboxDraft>(key: K, value: TaskInboxDraft[K]) => void;
  onImportingChange: (importing: boolean) => void;
}) {
  const hub = useHub();
  const editor = useRef<RichEditorHandle>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [fileDrop, setFileDrop] = useState(false);
  const [catalog, setCatalog] = useState<MentionCandidate[]>([]);
  const [catalogError, setCatalogError] = useState("");
  const workspaceIds = taskInboxWorkspaceIds(draft);
  const projectRoots = hub.workspaces
    .filter((entry) => workspaceIds.includes(entry.id))
    .flatMap(projectResourcePaths);
  const scope = JSON.stringify([workspaceIds, projectRoots]);
  useEffect(() => {
    let active = true;
    setCatalog([]);
    setCatalogError("");
    const load = computerId
      ? Promise.all(
          (workspaceIds.length ? workspaceIds : [""]).map((id) =>
            computerRequest<RemoteComposerCatalog>(computerId, "composer_catalog", {
              agentId: computerReference(draft.agentId)?.id || "",
              workspaceId: computerReference(id)?.id || "",
            }),
          ),
        ).then((catalogs) => [
          ...new Map(
            catalogs
              .flatMap((value) => value.mentions)
              .filter((entry) => entry.id.startsWith("resource:"))
              .map((entry) => [
                entry.id,
                { ...entry, kind: entry.kind as MentionCandidate["kind"] },
              ]),
          ).values(),
        ])
      : Promise.all((projectRoots.length ? projectRoots : [""]).map((root) => hub.scan(root))).then(
          () => [] as MentionCandidate[],
        );
    void load.then(
      (value) => {
        if (active) setCatalog(value);
      },
      (error) => {
        if (active) setCatalogError(errorText(error));
      },
    );
    return () => {
      active = false;
    };
  }, [computerId, draft.agentId, scope]);

  const importRemote = async (input: File | string): Promise<Attachment> => {
    let file: ComposerFile;
    if (typeof input === "string") {
      const imported = await call<Attachment>("import_attachment_path", { path: input });
      const { data } = await call<{ data: string }>("read_preview_asset", {
        cwd: "",
        path: imported.path,
      });
      file = { ...imported, data };
    } else file = await readComposerFile(input);
    const uploaded = await uploadComputerFile(computerId!, file);
    try {
      return await computerRequest<Attachment>(computerId!, "task_inbox_import_attachment", {
        uploadId: uploaded.id,
      });
    } finally {
      void computerRequest(computerId!, "upload_remove", { uploadId: uploaded.id }).catch(() => {});
    }
  };
  const { attachments, importing, addAttachments, pickFiles, setAttachments } =
    useComposerAttachments(undefined, editor, (text) => message(text, "error"), {
      value: draft.attachments || emptyAttachments,
      onChange: (value) => onChange("attachments", value),
      importFile: computerId ? importRemote : undefined,
    });
  useEffect(() => {
    onImportingChange(importing);
    return () => onImportingChange(false);
  }, [importing, onImportingChange]);
  const handlers = useRef({ addAttachments, disabled });
  handlers.current = { addAttachments, disabled };
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    let lastDrop = "";
    const drop = (
      event: Parameters<Parameters<ReturnType<typeof getCurrentWindow>["onDragDropEvent"]>[0]>[0],
    ) => {
      if (event.payload.type === "leave") {
        setFileDrop(false);
        return;
      }
      const rect = surface.current?.getBoundingClientRect();
      const p = event.payload.position;
      const scale = /Mac/i.test(navigator.platform) ? 1 : window.devicePixelRatio;
      const inside = !!(
        rect &&
        !handlers.current.disabled &&
        p.x / scale >= rect.left &&
        p.x / scale <= rect.right &&
        p.y / scale >= rect.top &&
        p.y / scale <= rect.bottom &&
        surface.current?.contains(document.elementFromPoint(p.x / scale, p.y / scale))
      );
      setFileDrop(inside && event.payload.type !== "drop");
      if (!inside || event.payload.type !== "drop" || !event.payload.paths.length) return;
      const signature = event.payload.paths.join("\u001f");
      if (signature === lastDrop) return;
      lastDrop = signature;
      window.setTimeout(() => {
        if (lastDrop === signature) lastDrop = "";
      }, 400);
      handlers.current.addAttachments(event.payload.paths);
      editor.current?.focus();
    };
    void Promise.all([
      getCurrentWindow().onDragDropEvent(drop),
      getCurrentWebview().onDragDropEvent(drop),
    ])
      .then((listeners) => {
        const off = () => listeners.forEach((listener) => listener());
        if (disposed) off();
        else cleanup = off;
      })
      .catch((error) => {
        if (!disposed) message(errorText(error), "error");
      });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);
  const addFiles = disabled ? undefined : (files: File[]) => addAttachments(files);
  return (
    <div className="inbox-field inbox-supplementary-field">
      <span>
        {translate("补充说明", "Supplementary explanation")}
        <small>{translate("可选", "Optional")}</small>
      </span>
      <div ref={surface} aria-busy={importing || undefined}>
        <ComposerSurface
          className={`inbox-composer${fileDrop ? " is-file-drop" : ""}`}
          onFiles={addFiles}
        >
          {fileDrop && (
            <div className="composer-drop-hint">
              {translate(
                "松开即可添加文件或图片",
                "You can add files or pictures if you release them.",
              )}
            </div>
          )}
          {computerId ? (
            <ComposerAttachmentList
              attachments={attachments}
              importing={importing}
              onRemove={
                disabled
                  ? undefined
                  : (id) => setAttachments((files) => files.filter((file) => file.id !== id))
              }
            />
          ) : (
            <ComposerAttachments
              attachments={attachments}
              importing={importing}
              disabled={disabled}
              onRemove={(id) => setAttachments((files) => files.filter((file) => file.id !== id))}
            />
          )}
          <RichEditor
            ref={editor}
            label={translate("补充说明", "Supplementary explanation")}
            value={draft.note}
            disabled={disabled}
            submitOnEnter={false}
            onSubmit={() => {}}
            onChange={(value, ids) => {
              onChange("note", value);
              onChange("mentionIds", ids);
            }}
            onFiles={addFiles}
            resources={
              computerId
                ? catalog
                : resourceMentions(hub.resources, ...projectRoots, hub.libraryRoot)
            }
            fileActionsOnly
            onAdd={
              disabled
                ? undefined
                : (kind) => {
                    if (kind === "file") void pickFiles();
                  }
            }
            placeholder={translate(
              "补充范围、验收要求，输入 @ 引用 Skill、MCP 等资源…",
              "Supplementary Scope, Receiving and Inspection Requirements, Enter @Reference Skill, MCP, etc....",
            )}
          />
          <div className="inbox-composer-toolbar">
            <Button
              className="icon-button"
              type="button"
              aria-label={translate("添加文件或图片", "Add files or images")}
              title={translate("添加文件或图片", "Add files or images")}
              disabled={disabled || importing}
              onClick={() => void pickFiles()}
            >
              <Paperclip size={17} aria-hidden="true" />
            </Button>
          </div>
        </ComposerSurface>
      </div>
      {(importing || catalogError) && (
        <p className="inbox-composer-hint" role="status">
          {importing
            ? translate(
                "正在添加附件，完成后即可保存或执行。",
                "An attachment is being added that can be saved or executed after completion.",
              )
            : translate(
                "资源建议暂不可用：{0}",
                "Resource proposal not available: {0}",
                catalogError,
              )}
        </p>
      )}
    </div>
  );
}
