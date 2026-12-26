import { t as translate } from "../lib/i18n";
import { useConversationSource } from "../lib/conversation-source";
import { useEffect, useRef, useState } from "react";
import { MessageFeedback, Button } from "@lumo/ui";
import { FileText } from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import {
  openChatImagePreview,
  openConversationImageInSystem,
  previewKind,
} from "../lib/file-preview";
import { useHub } from "../lib/store";
import { openSources } from "../lib/tool-resources";
import type { Attachment } from "../lib/types";
import { ImagePreviewDialog } from "./ImagePreviewDialog";
import { ImageCopyMenu } from "./ImageCopyMenu";
import { readImageUrlPng } from "../lib/image-clipboard";

export function MessageAttachment({
  attachment,
  sessionId,
  messageId,
}: {
  attachment: Attachment;
  sessionId?: string;
  messageId?: string;
}) {
  const source = useConversationSource();
  const { name, id, size, preview, mime } = attachment;
  const image = !!preview || mime.startsWith("image/") || previewKind(name) === "image";
  const previewButton = useRef<HTMLButtonElement>(null);
  const card = (
    <Button
      ref={previewButton}
      className="attachment-card attachment-preview"
      title={translate("预览 {0}", "Preview {0}", name)}
      aria-label={translate("预览附件 {0}", "MessageAttachment Preview attachment {0}", name)}
      disabled={!sessionId}
      data-message-file={!image && sessionId ? name : undefined}
      data-message-attachment={!image && sessionId ? id : undefined}
      onClick={!image && sessionId ? () => openSources(sessionId, id) : undefined}
    >
      {preview ? <img src={preview} alt="" /> : <FileText size={23} aria-hidden="true" />}
      <span>
        {name}
        <small>
          {size < 1024 * 1024
            ? `${Math.ceil(size / 1024)} KB`
            : `${(size / 1024 / 1024).toFixed(1)} MB`}
        </small>
      </span>
    </Button>
  );
  if (!sessionId || !image) return card;
  const readPng = async () => {
    if (desktop && !source && streamAttachmentImage(name, mime)) {
      const lease = await openChatImagePreview(sessionId, id);
      try {
        return await readImageUrlPng(lease.url);
      } finally {
        void call("close_html_preview", { id: lease.id }).catch(() => {});
      }
    }
    if (!desktop && !source && preview) return readImageUrlPng(preview);
    const result = source
      ? await readRemoteAttachment(source.readImage, messageId, id)
      : await readLocalAttachment(sessionId, id, /\.svg$/i.test(name) ? "image/svg+xml" : mime);
    const url = createAttachmentImageUrl(result);
    try {
      return await readImageUrlPng(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  return (
    <ImageCopyMenu readPng={readPng} onPreview={() => previewButton.current?.click()}>
      <span style={{ display: "contents" }}>
        <ImagePreviewDialog
          name={name}
          trigger={card}
          sessionId={sessionId}
          openInSystem={
            desktop && !source
              ? () =>
                  openConversationImageInSystem(sessionId, { kind: "attachment", attachmentId: id })
              : undefined
          }
        >
          <AttachmentImage attachment={attachment} sessionId={sessionId} messageId={messageId} />
        </ImagePreviewDialog>
      </span>
    </ImageCopyMenu>
  );
}

function streamAttachmentImage(name: string, mime: string) {
  return previewKind(name) === "image" && !/\.svg$/i.test(name) && mime !== "image/svg+xml";
}

async function readLocalAttachment(sessionId: string, id: string, mime: string) {
  const read = () =>
    call<{ data: string }>("read_chat_attachment", { sessionId, attachmentId: id });
  const { data } = await read().catch(async (error) => {
    if (!["会话不存在", "此来源不属于当前会话"].includes(errorText(error))) throw error;
    await useHub.getState().save();
    return read();
  });
  return { data, mime };
}

function readRemoteAttachment(
  read: NonNullable<ReturnType<typeof useConversationSource>>["readImage"],
  messageId: string | undefined,
  id: string,
) {
  if (!messageId)
    throw Error(
      translate("附件所属消息不存在", "Attachment associated with the message does not exist"),
    );
  return read(messageId, id, true);
}

function createAttachmentImageUrl({ data, mime }: { data: string; mime: string }) {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}

function AttachmentImage({
  attachment,
  sessionId,
  messageId,
}: {
  attachment: Attachment;
  sessionId: string;
  messageId?: string;
}) {
  const source = useConversationSource();
  const { id, name, mime, preview } = attachment;
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let release: (() => void) | undefined;
    async function load() {
      if (source) {
        const result = await readRemoteAttachment(source.readImage, messageId, id);
        if (!active) return;
        const objectUrl = createAttachmentImageUrl(result);
        release = () => URL.revokeObjectURL(objectUrl);
        setUrl(objectUrl);
        return;
      }
      if (desktop && streamAttachmentImage(name, mime)) {
        let source;
        try {
          source = await openChatImagePreview(sessionId, id);
        } catch (error) {
          if (!active) return;
          // A just-sent attachment may still be in the pending workspace save.
          await useHub.getState().save();
          if (!active) return;
          source = await openChatImagePreview(sessionId, id);
        }
        release = () => {
          void call("close_html_preview", { id: source.id }).catch(() => {});
        };
        if (active) setUrl(source.url);
        else release();
        return;
      }
      const result = await readLocalAttachment(
        sessionId,
        id,
        /\.svg$/i.test(name) ? "image/svg+xml" : mime,
      );
      if (!active) return;
      const objectUrl = createAttachmentImageUrl(result);
      release = () => URL.revokeObjectURL(objectUrl);
      setUrl(objectUrl);
    }
    void load().catch((reason) => {
      if (active) setError(errorText(reason));
    });
    return () => {
      active = false;
      release?.();
    };
  }, [sessionId, id, name, mime, messageId, source?.readImage]);

  return (
    <>
      {url && !error ? (
        <img
          crossOrigin="anonymous"
          src={url}
          alt={name}
          onError={() => setError(translate("无法读取图片", "Could not read image"))}
        />
      ) : (
        preview && <img src={preview} alt="" data-thumbnail />
      )}
      {error ? (
        <MessageFeedback>{error}</MessageFeedback>
      ) : (
        !url && <p role="status">{translate("正在加载图片…", "Loading Image…")}</p>
      )}
    </>
  );
}
