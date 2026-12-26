import { t as translate } from "../lib/i18n";
import { useConversationSource } from "../lib/conversation-source";
import { ErrorState, Button as UiButton } from "@lumo/ui";
import { useEffect, useState } from "react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import { ImagePreviewDialog, type ImagePreviewItem } from "./ImagePreviewDialog";
import { ImageCopyMenu } from "./ImageCopyMenu";
import { openConversationImageInSystem } from "../lib/file-preview";
import { toolImagePath } from "@lumo/protocol/activity";
export { toolImagePath };

// Native authorization reads and parses the workspace for every image.
// Avoid holding multiple copies when a row of screenshots scrolls into view.
let localRead = Promise.resolve();
function readLocalImage(sessionId: string, path: string, visible: () => boolean) {
  const result = localRead.then(() => {
    if (!visible() || !useHub.getState().sessions.some((s) => s.id === sessionId)) return;
    return call<{ data: string; mime?: string }>("read_tool_image", { sessionId, path });
  });
  localRead = result.then(
    () => {},
    () => {},
  );
  return result;
}

type ToolImageProps = {
  path: string;
  sessionId: string;
  messageId?: string;
  blockId?: string;
};

export function ToolImage(props: ToolImageProps) {
  return <ToolImagePreview {...props} />;
}

function ToolImagePreview({
  path,
  sessionId,
  messageId,
  blockId,
  inline = false,
}: ToolImageProps & { inline?: boolean }) {
  const source = useConversationSource();
  const [expanded, setExpanded] = useState(false);
  const [url, setUrl] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    let objectUrl = "";
    setUrl("");
    setError("");
    void (async () => {
      let result;
      if (source) {
        if (!messageId || !blockId)
          throw Error(
            translate(
              "图片所属执行记录不存在",
              "Image associated with the execution record does not exist",
            ),
          );
        result = await source.readImage(messageId, blockId, false);
      } else {
        const read = () => readLocalImage(sessionId, path, () => alive);
        try {
          result = await read();
        } catch (error) {
          if (!alive) return;
          // The host checks the saved transcript. Only a new local record can
          // be missing there while the image is already visible in the UI.
          const reason = errorText(error);
          if (reason !== "会话不存在" && reason !== "此图片不属于当前会话的工具产物") throw error;
          const hub = useHub.getState();
          const session = hub.sessions.find((s) => s.id === sessionId);
          if (
            !hub.ready ||
            !path ||
            !session?.messages.some(
              (m) =>
                (!messageId || m.id === messageId) &&
                m.blocks.some((b) => (!blockId || b.id === blockId) && toolImagePath(b) === path),
            )
          )
            throw error;
          await hub.save();
          if (!alive) return;
          result = await read();
        }
      }
      if (!alive || !result) return;
      const data = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0));
      objectUrl = URL.createObjectURL(new Blob([data], { type: result.mime || "image/png" }));
      setUrl(objectUrl);
    })().catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, sessionId, messageId, blockId, source?.readImage]);
  const name = path.split(/[\\/]/).pop() || translate("图片", "Image");
  const content = error ? (
    <ErrorState error={error} title={translate("无法读取图片", "Could not read image")} />
  ) : url ? (
    <img src={url} alt={name} />
  ) : (
    <span role="status">{translate("正在加载图片…", "Loading pictures...")}</span>
  );
  if (inline) return content;
  const gallery: ImagePreviewItem[] = [];
  const session = source?.session || useHub.getState().sessions.find((s) => s.id === sessionId);
  for (const message of expanded ? session?.messages || [] : []) {
    for (const block of message.blocks) {
      const imagePath = toolImagePath(block);
      if (!imagePath || gallery.some((item) => item.id === imagePath)) continue;
      const current = imagePath === path;
      gallery.push({
        id: imagePath,
        name: imagePath.split(/[\\/]/).pop() || translate("图片", "Image"),
        openInSystem:
          desktop && !source
            ? () => openConversationImageInSystem(sessionId, { kind: "tool", path: imagePath })
            : undefined,
        children: current ? (
          content
        ) : (
          <ToolImagePreview
            inline
            path={imagePath}
            sessionId={sessionId}
            messageId={message.id}
            blockId={block.id}
          />
        ),
      });
    }
  }
  return (
    <ImageCopyMenu disabled={!url || !!error}>
      <figure className="tool-image">
        {error ? (
          <ErrorState error={error} title={translate("无法读取图片", "Could not read image")} />
        ) : url ? (
          <ImagePreviewDialog
            imageId={path}
            name={name}
            sessionId={sessionId}
            gallery={gallery}
            onOpenChange={setExpanded}
            openInSystem={
              desktop && !source
                ? () => openConversationImageInSystem(sessionId, { kind: "tool", path })
                : undefined
            }
            trigger={
              <UiButton
                className="tool-image-thumbnail"
                aria-label={translate("查看大图：{0}", "View Large Chart: {0}", name)}
              >
                <img src={url} alt={name} />
              </UiButton>
            }
          >
            <img src={url} alt={name} />
          </ImagePreviewDialog>
        ) : (
          <span
            className="spin"
            role="status"
            aria-label={translate("正在加载图片", "Loading pictures")}
          >
            ◌
          </span>
        )}
      </figure>
    </ImageCopyMenu>
  );
}
