import { useRef, useState, type Ref } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { readComposerFile, type ComposerFile } from "@lumo/ui/composer-files";
import {
  teamChatFileLimit,
  teamChatImageTypes,
  type TeamChatUpload,
} from "@lumo/protocol/team-chat";
import { ArrowUp, FileText, ImagePlus, Paperclip, X } from "lucide-react";
import { t } from "../lib/i18n";
import { ComposerSurface } from "./ComposerSurface";
import "./TeamCommentComposer.less";

export type TeamCommentDraft = { text: string; files: ComposerFile[] };
export const emptyTeamCommentDraft: TeamCommentDraft = { text: "", files: [] };

export function TeamCommentComposer({
  draft,
  onDraft,
  onSend,
  onCancel,
  inputRef,
  label,
  placeholder,
  sendLabel,
  maxLength,
  busy,
  sending = busy,
  allowFiles = false,
}: {
  draft: TeamCommentDraft;
  onDraft: (update: (prior: TeamCommentDraft) => TeamCommentDraft) => void;
  onSend: (text: string, files: TeamChatUpload[]) => void;
  onCancel?: () => void;
  inputRef?: Ref<HTMLTextAreaElement>;
  label: string;
  placeholder: string;
  sendLabel: string;
  maxLength: number;
  busy: boolean;
  sending?: boolean;
  allowFiles?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const reading = useRef(false);
  const [readingFiles, setReadingFiles] = useState(false);
  const [error, setError] = useState("");
  const text = draft.text.trim();
  const canSend = !!text || !!draft.files.length;

  async function addFiles(files: File[]) {
    if (!files.length || busy || reading.current) return;
    if (!allowFiles && files.some((file) => !teamChatImageTypes.includes(file.type))) {
      setError(t("请选择 PNG、JPEG、WebP 或 GIF 图片", "Choose PNG, JPEG, WebP, or GIF images"));
      return;
    }
    const all = [...draft.files, ...files];
    if (
      all.length > 4 ||
      all.some((file) => !file.size) ||
      all.reduce((total, file) => total + file.size, 0) > teamChatFileLimit
    ) {
      setError(
        allowFiles
          ? t(
              "最多添加 4 个非空附件，总大小不超过 2 MiB",
              "Add up to 4 nonempty files, totaling up to 2 MiB",
            )
          : t("最多添加 4 张图片，总大小不超过 2 MiB", "Add up to 4 images, totaling up to 2 MiB"),
      );
      return;
    }
    reading.current = true;
    setReadingFiles(true);
    setError("");
    try {
      const uploads = await Promise.all(files.map(readComposerFile));
      onDraft((prior) => ({ ...prior, files: [...prior.files, ...uploads] }));
    } catch {
      setError(t("无法读取附件", "Could not read the attachment"));
    } finally {
      reading.current = false;
      setReadingFiles(false);
    }
  }

  return (
    <form
      className="composer-wrap team-task-comment-form"
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSend || busy || reading.current) return;
        setError("");
        onSend(
          text,
          draft.files.map(({ name, data }) => ({ name, data })),
        );
      }}
    >
      <MessageFeedback>{error}</MessageFeedback>
      <ComposerSurface className="team-task-comment-editor" onFiles={addFiles}>
        <textarea
          ref={inputRef}
          aria-label={label}
          placeholder={placeholder}
          value={draft.text}
          onChange={(event) => {
            const text = event.target.value;
            onDraft((prior) => ({ ...prior, text }));
          }}
          onPaste={(event) => {
            const files = [...event.clipboardData.files].filter(
              (file) => allowFiles || file.type.startsWith("image/"),
            );
            if (!files.length) return;
            if (!event.clipboardData.getData("text/plain")) event.preventDefault();
            void addFiles(files);
          }}
          maxLength={maxLength}
          rows={2}
          readOnly={busy}
        />
        {!!draft.files.length && (
          <ul
            className="team-task-comment-draft-images"
            aria-label={
              allowFiles
                ? t("待发送附件", "Attachments to send")
                : t("待发送图片", "Images to send")
            }
          >
            {draft.files.map(({ id, name, preview }) => (
              <li key={id} className={preview ? undefined : "team-comment-draft-file"} title={name}>
                {preview ? (
                  <img src={preview} alt={name} />
                ) : (
                  <>
                    <FileText size={18} aria-hidden="true" />
                    <span>{name}</span>
                  </>
                )}
                <Button
                  className="icon-button"
                  type="button"
                  disabled={busy || readingFiles}
                  aria-label={t("移除 {0}", "Remove {0}", name)}
                  onClick={() => {
                    setError("");
                    onDraft((prior) => ({
                      ...prior,
                      files: prior.files.filter((file) => file.id !== id),
                    }));
                  }}
                >
                  <X size={13} aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="composer-bottom team-task-comment-form-actions">
          <Button
            className="plain team-task-comment-add-image"
            type="button"
            disabled={busy || readingFiles}
            onClick={() => input.current?.click()}
          >
            {allowFiles ? (
              <Paperclip size={16} aria-hidden="true" />
            ) : (
              <ImagePlus size={16} aria-hidden="true" />
            )}
            {allowFiles ? t("添加附件", "Add attachments") : t("添加图片", "Add images")}
          </Button>
          <input
            type="file"
            ref={input}
            accept={allowFiles ? undefined : teamChatImageTypes.join(",")}
            multiple
            hidden
            disabled={busy || readingFiles}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              void addFiles(files);
            }}
          />
          {onCancel && (
            <Button className="plain" type="button" disabled={busy} onClick={onCancel}>
              {t("取消", "Cancel")}
            </Button>
          )}
          <Button
            className="send-button"
            type="submit"
            aria-label={sendLabel}
            title={sendLabel}
            loading={sending}
            disabled={busy || readingFiles || !canSend}
          >
            {!sending && <ArrowUp size={19} aria-hidden="true" />}
          </Button>
        </div>
      </ComposerSurface>
    </form>
  );
}
