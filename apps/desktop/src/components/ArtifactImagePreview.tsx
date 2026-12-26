import { t as translate } from "../lib/i18n";
import { useCallback, useState } from "react";
import { MessageFeedback } from "@lumo/ui";
import { Maximize2 } from "lucide-react";
import { call, desktop } from "../lib/bridge";
import { useConversationSource } from "../lib/conversation-source";
import { previewKind } from "../lib/file-preview";
import { sameArtifactPath, useSessionArtifacts } from "../lib/session-artifacts";
import { useArtifactMedia } from "../lib/use-artifact-media";
import { useFileReferenceTarget } from "./FileReferenceMenu";
import { ImagePreviewDialog, type ImagePreviewItem } from "./ImagePreviewDialog";
import { ImageCopyMenu } from "./ImageCopyMenu";
import { ToolIconButton } from "./Tooltip";

function GalleryImage({
  cwd,
  path,
  revision,
  artifactMessageId,
}: {
  cwd: string;
  path: string;
  revision: number;
  artifactMessageId: string;
}) {
  const source = useConversationSource();
  const readAsset = useCallback(
    () => source!.call<{ data: string }>("read_preview_asset", { cwd, path, artifactMessageId }),
    [source?.call, cwd, path, artifactMessageId],
  );
  const { url, error } = useArtifactMedia({
    cwd,
    path,
    revision,
    readAsset: source ? readAsset : undefined,
  });
  if (error) return <MessageFeedback>{error}</MessageFeedback>;
  if (!url) return <span role="status">{translate("正在加载图片…", "Loading pictures...")}</span>;
  return (
    <img crossOrigin="anonymous" src={url} alt={path.split(/[\\/]/).pop()} draggable={false} />
  );
}

export function ArtifactImagePreview({
  cwd,
  url,
  path,
  thumbnail,
  sessionId,
  openInSystem,
  revision,
}: {
  cwd: string;
  url: string;
  path: string;
  thumbnail?: string;
  sessionId?: string;
  openInSystem?: () => Promise<unknown>;
  revision: number;
}) {
  const source = useConversationSource();
  const [expanded, setExpanded] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const artifacts = useSessionArtifacts(sessionId, cwd, expanded, source);
  const fileReference = useFileReferenceTarget();
  const ready = !!url && loaded && !failed;
  const name = path.split(/[\\/]/).pop() || path;
  const gallery: ImagePreviewItem[] = [];
  for (const file of artifacts.groups.flatMap((group) => group.files)) {
    if (
      previewKind(file.path) !== "image" ||
      gallery.some((item) => sameArtifactPath(item.id, file.path, cwd))
    )
      continue;
    const current = sameArtifactPath(file.path, path, cwd);
    gallery.push({
      id: current ? path : file.path,
      name: file.name,
      openInSystem: current
        ? openInSystem
        : desktop && !source
          ? () => call("open_preview_in_system", { cwd, path: file.path })
          : undefined,
      children: current ? (
        <img crossOrigin="anonymous" src={url} alt={name} draggable={false} />
      ) : (
        <GalleryImage
          cwd={cwd}
          path={file.path}
          revision={revision}
          artifactMessageId={file.messageId}
        />
      ),
    });
  }
  return (
    <div className="artifact-image">
      <div className="artifact-image-actions">
        <ImagePreviewDialog
          imageId={path}
          name={name}
          sessionId={sessionId}
          openInSystem={openInSystem}
          gallery={gallery}
          onOpenChange={setExpanded}
          trigger={
            <ToolIconButton
              className="icon-button"
              disabled={!ready}
              tooltip={translate("全屏查看图片", "View pictures on fullscreen")}
            >
              <Maximize2 size={15} aria-hidden="true" />
            </ToolIconButton>
          }
        >
          <img crossOrigin="anonymous" src={url} alt={name} draggable={false} />
        </ImagePreviewDialog>
      </div>
      <div className="artifact-image-stage">
        {thumbnail && !ready && <img src={thumbnail} alt="" />}
        {url && !failed && (
          <ImageCopyMenu disabled={!ready} fileReference={fileReference}>
            <img
              tabIndex={0}
              crossOrigin="anonymous"
              src={url}
              alt={name}
              decoding="async"
              style={{ visibility: loaded ? "visible" : "hidden" }}
              onLoad={() => setLoaded(true)}
              onError={() => setFailed(true)}
            />
          </ImageCopyMenu>
        )}
        {!ready && (
          <span className="artifact-image-status" role="status">
            {failed
              ? translate("无法读取图片", "Could not read image")
              : translate("正在加载图片…", "Loading pictures...")}
          </span>
        )}
        {failed && (
          <MessageFeedback>
            {translate(
              "无法读取图片，请重新打开。",
              "Could not read the image. Reopen it to try again.",
            )}
          </MessageFeedback>
        )}
      </div>
    </div>
  );
}
