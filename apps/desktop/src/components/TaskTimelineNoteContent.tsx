import { t as translate } from "../lib/i18n";
import { useEffect, useState } from "react";
import { Button, MessageFeedback, message } from "@lumo/ui";
import { ArrowUpRight, Download, FileText, Image as ImageIcon } from "lucide-react";
import { taskInboxNoteText, type TaskInboxItem } from "@lumo/protocol/task-inbox";
import { errorText } from "../lib/bridge";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import { previewKind } from "../lib/file-preview";
import { SESSION_MENTION_PREFIX } from "../lib/session-mentions";
import {
  openTaskTimelineSession,
  readTaskTimelineAttachment,
  taskTimelineMentionTokens,
  type TaskTimelineSavedNote,
} from "../lib/task-timeline";
import type { Attachment } from "../lib/types";
import { ImagePreviewDialog } from "./ImagePreviewDialog";
import { MessageMarkdown } from "./MessageMarkdown";
import { PanelLoading } from "./PanelLoading";

export function TaskTimelineNoteContent({
  item,
  entry,
}: {
  item: TaskInboxItem;
  entry: TaskTimelineSavedNote;
}) {
  const owner = computerReference(item.id);
  const mentions = new Map(
    taskTimelineMentionTokens(entry.text)
      .filter(({ id }) => entry.mentionIds?.includes(id))
      .map(({ id, name }) => [id, name]),
  );
  const conversations = [...mentions].filter(([id]) => id.startsWith(SESSION_MENTION_PREFIX));
  return (
    <>
      {entry.text && (
        <MessageMarkdown
          text={taskInboxNoteText(entry.text)}
          mentionNames={mentions.size ? [...mentions.values()] : undefined}
          remote={!!owner}
          sessionId={item.sessionId}
        />
      )}
      {!!conversations.length && (
        <div
          className="task-timeline-session-actions"
          aria-label={translate("引用会话", "Quote Session")}
        >
          {conversations.map(([id, name]) => {
            const sessionId = id.slice(SESSION_MENTION_PREFIX.length);
            return (
              <Button
                key={id}
                className="secondary"
                title={name}
                aria-label={translate("打开引用会话 {0}", "Open referenced session {0}", name)}
                onClick={() => {
                  try {
                    openTaskTimelineSession(
                      owner ? computerObjectId(owner.deviceId, sessionId) : sessionId,
                    );
                  } catch (reason) {
                    message(errorText(reason), "error");
                  }
                }}
              >
                <span>{name}</span> <ArrowUpRight size={12} aria-hidden="true" />
              </Button>
            );
          })}
        </div>
      )}
      {!!entry.attachments?.length && (
        <div
          className="message-attachments task-timeline-attachments"
          aria-label={translate("记录附件", "Record attachment")}
        >
          {entry.attachments.map((attachment) => (
            <TimelineAttachment
              key={attachment.id}
              taskId={item.id}
              noteId={entry.id}
              attachment={attachment}
            />
          ))}
        </div>
      )}
    </>
  );
}

function TimelineAttachment({
  taskId,
  noteId,
  attachment,
}: {
  taskId: string;
  noteId: string;
  attachment: Attachment;
}) {
  const [loading, setLoading] = useState(false);
  const { name, mime, size } = attachment;
  const image = mime.startsWith("image/") || previewKind(name) === "image";
  const thumbnail = attachment.preview?.startsWith("data:image/png;base64,")
    ? attachment.preview
    : undefined;
  const sizeLabel =
    size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`;
  const download = async () => {
    setLoading(true);
    try {
      const file = await readTaskTimelineAttachment(taskId, noteId, attachment);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      message(errorText(reason), "error");
    } finally {
      setLoading(false);
    }
  };
  const card = (
    <Button
      type="button"
      className="attachment-card attachment-preview"
      title={name}
      aria-label={
        image
          ? translate("预览图片 {0}", "Preview image {0}", name)
          : translate("下载附件 {0}", "Download attachment {0}", name)
      }
      onClick={image ? undefined : () => void download()}
      loading={loading}
      disabled={loading}
    >
      {thumbnail ? (
        <img src={thumbnail} alt="" />
      ) : image ? (
        <ImageIcon size={20} aria-hidden="true" />
      ) : (
        <FileText size={20} aria-hidden="true" />
      )}
      <span>
        {name}
        <small>{sizeLabel}</small>
      </span>
      {!image && <Download size={13} aria-hidden="true" />}
    </Button>
  );
  return image ? (
    <ImagePreviewDialog name={name} trigger={card}>
      <TimelineAttachmentImage
        taskId={taskId}
        noteId={noteId}
        attachment={attachment}
        thumbnail={thumbnail}
      />
    </ImagePreviewDialog>
  ) : (
    card
  );
}

function TimelineAttachmentImage({
  taskId,
  noteId,
  attachment,
  thumbnail,
}: {
  taskId: string;
  noteId: string;
  attachment: Attachment;
  thumbnail?: string;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    let objectUrl = "";
    void readTaskTimelineAttachment(taskId, noteId, attachment)
      .then((file) => {
        if (!alive) return;
        const image = /\.svg$/i.test(file.name) ? file.slice(0, file.size, "image/svg+xml") : file;
        objectUrl = URL.createObjectURL(image);
        setUrl(objectUrl);
      })
      .catch((reason) => {
        if (alive) setError(errorText(reason));
      });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [taskId, noteId, attachment]);
  const src = url && !error ? url : thumbnail;
  return (
    <>
      {src && (
        <img
          src={src}
          alt={attachment.name}
          data-thumbnail={src === thumbnail || undefined}
          onError={() => setError(translate("无法读取图片", "Could not read image"))}
        />
      )}
      {error ? (
        <MessageFeedback>{error}</MessageFeedback>
      ) : (
        !url && <PanelLoading label={translate("正在加载图片", "Loading image")} />
      )}
    </>
  );
}
