import { t as translate } from "../lib/i18n";
import { createContext, useCallback, useContext, type ComponentProps } from "react";
import { useConversationSource } from "../lib/conversation-source";
import { artifactPath, previewKind } from "../lib/file-preview";
import { call, desktop } from "../lib/bridge";
import { useHub } from "../lib/store";
import { useArtifactMedia } from "../lib/use-artifact-media";
import { externalImageLink } from "../lib/image-clipboard";
import { ImageCopyMenu } from "./ImageCopyMenu";

export const MarkdownImageSession = createContext<string | undefined>(undefined);

type ImageProps = ComponentProps<"img">;

export function MarkdownImage({ src, alt, cwd, ...props }: ImageProps & { cwd?: string }) {
  const sessionId = useContext(MarkdownImageSession);
  const source = useConversationSource();
  const path = src && !src.startsWith("//") ? artifactPath(src) : null;
  if (path && (source || desktop)) {
    if (previewKind(path) !== "image" || (!source && !cwd && !sessionId))
      return <UnavailableImage alt={alt} />;
    return (
      <FileMarkdownImage
        {...props}
        key={JSON.stringify([source?.deviceId, source?.session.id, sessionId, cwd, path])}
        alt={alt}
        cwd={cwd || ""}
        path={path}
        sessionId={sessionId}
        readRemote={source?.call}
      />
    );
  }
  if (!src) return <UnavailableImage alt={alt} />;
  return (
    <ImageCopyMenu link={externalImageLink(src)}>
      <img tabIndex={0} {...props} src={src} alt={alt || ""} />
    </ImageCopyMenu>
  );
}

function FileMarkdownImage({
  cwd,
  path,
  sessionId,
  readRemote,
  alt,
  onError,
  ...props
}: ImageProps & {
  cwd: string;
  path: string;
  sessionId?: string;
  readRemote?: typeof call;
}) {
  const readAsset = useCallback(async () => {
    if (readRemote) return readRemote<{ data: string }>("read_preview_asset", { path });
    let base = cwd;
    if (!base && sessionId) {
      const { sessions, workspaces } = useHub.getState();
      const session = sessions.find((item) => item.id === sessionId);
      base =
        session?.directory ||
        workspaces.find((item) => item.id === session?.workspaceId)?.path ||
        (await call<string>("session_directory", { id: sessionId }));
    }
    return call<{ data: string }>("read_workspace_asset", { cwd: base, path });
  }, [cwd, path, readRemote, sessionId]);
  const { url, error, setError } = useArtifactMedia({ cwd, path, readAsset });
  if (error) return <UnavailableImage alt={alt} error={error} />;
  if (!url) return <span role="status">{translate("正在加载图片…", "Loading Image…")}</span>;
  return (
    <ImageCopyMenu>
      <img
        tabIndex={0}
        {...props}
        src={url}
        alt={alt || ""}
        decoding="async"
        onError={(event) => {
          setError(translate("图片格式无效或文件已损坏", "MarkdownImage · Invalid image format or file is damaged."));
          onError?.(event);
        }}
      />
    </ImageCopyMenu>
  );
}

function UnavailableImage({ alt, error }: { alt?: string; error?: string }) {
  return (
    <span role="status" title={error}>
      {alt
        ? translate("无法显示图片（{0}）", "Unable to show pictures ({0})", alt)
        : translate("无法显示图片", "Could not display image")}
    </span>
  );
}
