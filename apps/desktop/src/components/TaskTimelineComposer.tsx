import { t as translate } from "../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Button } from "@lumo/ui";
import { ComposerAttachmentList } from "@lumo/ui/composer";
import { Paperclip, X } from "lucide-react";
import type { TaskInboxItem, TaskTimelineNoteInput } from "@lumo/protocol/task-inbox";
import { desktop, errorText, uid } from "../lib/bridge";
import { computerReference } from "../lib/computer-identity";
import {
  importComputerTaskAttachment,
  saveTaskTimelineNote,
  type TaskTimelineReferenceOptions,
  type TaskTimelineSavedNote,
} from "../lib/task-timeline";
import { useComposerDropZone } from "../lib/use-composer-drop-zone";
import type { Attachment } from "../lib/types";
import { ComposerAttachments, useComposerAttachments } from "./ComposerAttachments";
import { ComposerSendButton, ComposerSurface } from "./ComposerSurface";
import { Modal } from "./Modal";
import { RichEditor, type RichEditorHandle } from "./RichEditor";

const emptyAttachments: Attachment[] = [];

export function TaskTimelineComposer({
  item,
  initial,
  mode,
  disabled,
  rich,
  catalog,
  onSaved,
  onClose,
}: {
  item: TaskInboxItem;
  initial?: TaskTimelineNoteInput;
  mode: "record" | "comment" | "reply" | "edit";
  disabled: boolean;
  rich: boolean;
  catalog?: TaskTimelineReferenceOptions;
  onSaved: (entry: TaskTimelineSavedNote, editing: boolean) => void;
  onClose?: () => void;
}) {
  const [draft, setDraft] = useState<TaskTimelineNoteInput>(
    () => initial || { id: uid(), text: "" },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const editor = useRef<RichEditorHandle>(null);
  const surface = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const computer = computerReference(item.id);
  useEffect(() => {
    if (rich && catalog) editor.current?.refreshReferences();
  }, [rich, catalog]);
  const { attachments, importing, addAttachments, pickFiles, setAttachments } =
    useComposerAttachments(undefined, editor, setError, {
      value: draft.attachments || emptyAttachments,
      onChange: (value) => setDraft((previous) => ({ ...previous, attachments: value })),
      importFile: computer
        ? (input) => importComputerTaskAttachment(computer.deviceId, input)
        : undefined,
    });
  const { dragging, ...dropHandlers } = useComposerDropZone(surface, {
    onFiles: addAttachments,
    onError: setError,
    onFocus: () => editor.current?.focus(),
    enabled: rich && !disabled && !busy,
  });
  const attach = () => (desktop ? void pickFiles() : fileInput.current?.click());
  const recording = mode === "record";
  const editing = mode === "edit";
  const cancelLabel = translate("取消", "Cancel");
  const label = {
    edit: translate("记录内容", "Record content"),
    record: translate("补充记录", "Supplementary records"),
    comment: translate("评论内容", "Comment content"),
    reply: translate("回复内容", "Contents of response"),
  }[mode];
  const submitLabel = {
    edit: translate("保存记录", "Save record"),
    record: translate("提交记录", "Submit record"),
    comment: translate("发送评论", "Send comment"),
    reply: translate("发送回复", "Send reply"),
  }[mode];
  const onRemove = (id: string) =>
    setAttachments((files) => files.filter((file) => file.id !== id));
  const ready = !disabled && !busy && !importing && (!!draft.text.trim() || attachments.length > 0);
  const submit = async () => {
    if (!ready || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const { id, revision, text } = draft;
      const saved = await saveTaskTimelineNote(
        item.id,
        rich
          ? { ...draft, mentionIds: draft.mentionIds || [], attachments }
          : { id, revision, text },
      );
      if (recording) setDraft({ id: uid(), text: "" });
      onSaved(saved, editing);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const form = (
    <form
      className="task-timeline-composer-form"
      data-mode={mode}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="task-timeline-compose-area" ref={surface} {...dropHandlers}>
        <ComposerSurface className={`task-timeline-composer${dragging ? " is-file-drop" : ""}`}>
          {dragging && (
            <div className="composer-drop-hint">
              {translate(
                "松开即可添加文件或图片",
                "You can add files or pictures if you release them.",
              )}
            </div>
          )}
          {computer || !desktop ? (
            <ComposerAttachmentList
              attachments={attachments}
              importing={importing}
              onRemove={rich ? onRemove : undefined}
              removeDisabled={disabled || busy}
            />
          ) : (
            <ComposerAttachments
              attachments={attachments}
              importing={importing}
              disabled={!rich || disabled || busy}
              onRemove={onRemove}
            />
          )}
          <RichEditor
            ref={editor}
            label={label}
            value={draft.text}
            autoFocus={!recording}
            disabled={disabled || busy}
            formatting={recording || editing}
            submitOnEnter={recording ? "modifier" : !editing}
            onChange={(text, mentionIds) => setDraft((value) => ({ ...value, text, mentionIds }))}
            onSubmit={() => void submit()}
            onFiles={rich && !disabled && !busy ? addAttachments : undefined}
            members={rich ? catalog?.members : undefined}
            resources={rich ? catalog?.resources : undefined}
            mentionSources={rich ? catalog?.sources : undefined}
            fileActionsOnly
            escapeMentions
            onAdd={rich ? attach : undefined}
            placeholder={
              mode === "comment"
                ? translate("写评论…", "Write a comment...")
                : mode === "reply"
                  ? translate("写回复…", "Write reply…")
                  : translate(
                      "补充进展、变更原因或验收结果…",
                      "Supplemental progress, change of cause or acceptance results...",
                    )
            }
          />
          <div className="composer-bottom task-timeline-composer-actions">
            {rich && (
              <>
                {!desktop && (
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    hidden
                    onChange={(event) => {
                      addAttachments([...(event.currentTarget.files || [])]);
                      event.currentTarget.value = "";
                    }}
                  />
                )}
                <Button
                  type="button"
                  className="icon-button"
                  aria-label={translate("添加文件或图片", "Add files or images")}
                  title={translate("添加文件或图片", "Add files or images")}
                  disabled={disabled || busy || importing}
                  onClick={attach}
                >
                  <Paperclip size={16} aria-hidden="true" />
                </Button>
              </>
            )}
            <span className="composer-spacer" />
            {!editing && onClose && (
              <Button
                type="button"
                className={recording ? "secondary" : "icon-button"}
                disabled={busy}
                onClick={onClose}
                aria-label={
                  recording
                    ? translate("收起补充记录", "Collection of supplementary records")
                    : cancelLabel
                }
                title={recording ? undefined : cancelLabel}
              >
                {recording ? translate("收起", "Collapse") : <X size={16} aria-hidden="true" />}
              </Button>
            )}
            {!editing && (
              <ComposerSendButton
                type="submit"
                disabled={!ready}
                loading={busy}
                title={recording ? `${submitLabel} · ⌘ / Ctrl + Enter` : submitLabel}
                aria-label={submitLabel}
                aria-keyshortcuts={recording ? "Meta+Enter Control+Enter" : undefined}
              />
            )}
          </div>
        </ComposerSurface>
      </div>
      {error && (
        <p className="inbox-operation-error" role="alert">
          {error}
        </p>
      )}
      {editing && (
        <div className="modal-actions">
          <Button type="button" className="secondary" disabled={busy} onClick={onClose}>
            {translate("取消", "Cancel")}
          </Button>
          <Button type="submit" className="primary" disabled={!ready} loading={busy}>
            {translate("保存记录", "Save record")}
          </Button>
        </div>
      )}
    </form>
  );
  return editing ? (
    <Modal
      title={translate("编辑记录", "Edit Records")}
      className="task-timeline-edit-modal"
      onClose={() => {
        if (!pending.current) onClose?.();
      }}
    >
      {form}
    </Modal>
  ) : (
    form
  );
}
