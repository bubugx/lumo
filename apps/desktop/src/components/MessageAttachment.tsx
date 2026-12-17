import { useConversationSource } from "../lib/conversation-source";
import { useEffect, useState } from "react";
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
  const card = (
    <Button
      className="attachment-card attachment-preview"
      title={`预览 ${name}`}
      aria-label={`预览附件 ${name}`}
      disabled={!sessionId}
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
  if (!image || !sessionId) return card;
  return (
    <ImagePreviewDialog
      name={name}
      trigger={card}
      sessionId={sessionId}
      openInSystem={
        desktop && !source
          ? () => openConversationImageInSystem(sessionId, { kind: "attachment", attachmentId: id })
          : undefined
      }
    >
      <AttachmentImage attachment={attachment} sessionId={sessionId} messageId={messageId} />
    </ImagePreviewDialog>
  );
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
    const svg = /\.svg$/i.test(name) || mime === "image/svg+xml";
    async function load() {
      if (source) {
        if (!messageId) throw Error("附件所属消息不存在");
        const result = await source.readImage(messageId, id, true);
        if (!active) return;
        const data = Uint8Array.from(atob(result.data), (character) => character.charCodeAt(0));
        const objectUrl = URL.createObjectURL(new Blob([data], { type: result.mime }));
        release = () => URL.revokeObjectURL(objectUrl);
        setUrl(objectUrl);
        return;
      }
      if (desktop && previewKind(name) === "image" && !svg) {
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
      const read = () =>
        call<{ data: string }>("read_chat_attachment", { sessionId, attachmentId: id });
      const { data } = await read().catch(async () => {
        await useHub.getState().save();
        return read();
      });
      if (!active) return;
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const objectUrl = URL.createObjectURL(
        new Blob([bytes], { type: svg ? "image/svg+xml" : mime }),
      );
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
          onError={() => setError("无法读取图片")}
        />
      ) : (
        preview && <img src={preview} alt="" data-thumbnail />
      )}
      {error ? (
        <MessageFeedback>{error}</MessageFeedback>
      ) : (
        !url && <p role="status">正在加载图片…</p>
      )}
    </>
  );
}
