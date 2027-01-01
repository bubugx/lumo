import { Button, MessageFeedback } from "@lumo/ui";
import { Download, File, Image } from "lucide-react";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  decodeTeamChatFile,
  teamChatFilePreviewKind,
  type TeamChatFile as FileSpec,
} from "@lumo/protocol/team-chat";
import { teamCall, useTeamComputer } from "../lib/computer-teams";
import { errorText } from "../lib/bridge";
import { t, useLocale } from "../lib/i18n";
import { ImagePreviewDialog } from "./ImagePreviewDialog";
import { downloadTeamFile, OpenTeamFilePreview } from "./TeamFilePreview";

export function TeamChatFile({
  teamId,
  messageId,
  info,
  file,
  taskId,
}: {
  teamId: string;
  messageId: string;
  info: FileSpec;
  file: number;
  taskId?: string;
}) {
  const locale = useLocale();
  const deviceId = useTeamComputer();
  const openFilePreview = useContext(OpenTeamFilePreview);
  const image = teamChatFilePreviewKind(info) === "image";
  const card = useRef<HTMLDivElement>(null);
  const [requested, setRequested] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [imageError, setImageError] = useState("");
  const [thumbnail, setThumbnail] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const readAsset = useCallback(async () => {
    const data = await teamCall<string>(
      deviceId,
      taskId ? "team_task_comment_image" : "team_chat_file",
      { teamId, messageId, file, ...(taskId ? { taskId } : {}) },
    );
    return { data };
  }, [deviceId, teamId, messageId, taskId, file]);
  const attachment = {
    ...info,
    id: JSON.stringify([deviceId, teamId, taskId, messageId, file]),
    readAsset,
  };

  useEffect(() => {
    if (!image || requested) return;
    if (typeof IntersectionObserver === "undefined") {
      setRequested(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setRequested(true);
    });
    if (card.current) observer.observe(card.current);
    return () => observer.disconnect();
  }, [image, requested]);

  useEffect(() => {
    setThumbnail("");
    setImageError("");
    if (!image || !requested) return;
    let active = true;
    let url: string | undefined;
    void readAsset()
      .then(({ data }) => {
        if (!active) return;
        url = URL.createObjectURL(new Blob([decodeTeamChatFile(data)], { type: info.mime }));
        setThumbnail(url);
      })
      .catch((reason) => {
        if (active) setImageError(errorText(reason));
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, image, info.mime, readAsset, requested]);

  async function download() {
    setDownloading(true);
    setDownloadError("");
    try {
      await downloadTeamFile(attachment);
    } catch (reason) {
      setDownloadError(errorText(reason));
    } finally {
      setDownloading(false);
    }
  }

  const size = Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
    info.size < 1024 ? info.size : info.size / 1024,
  );
  const sizeLabel = `${size} ${info.size < 1024 ? "B" : "KB"}`;
  const previewLabel =
    image && !openFilePreview
      ? t("查看大图 {0}", "View full-size image {0}", info.name)
      : t("预览 {0}", "Preview {0}", info.name);
  const trigger = (
    <Button
      className="plain team-chat-file-trigger"
      aria-label={previewLabel}
      onClick={(event) => {
        if (!openFilePreview) return;
        const button = event.currentTarget;
        openFilePreview({
          ...attachment,
          restoreFocus: () => button.focus({ preventScroll: true }),
        });
      }}
    >
      {image && thumbnail && <img className="team-chat-image" src={thumbnail} alt="" />}
      <span className="team-chat-file-row">
        <span className="team-chat-file-icon">
          {image ? <Image size={18} aria-hidden="true" /> : <File size={18} aria-hidden="true" />}
        </span>
        <span className="team-chat-file-label">
          <strong title={info.name}>{info.name}</strong>
          <small>{sizeLabel}</small>
        </span>
      </span>
    </Button>
  );
  return (
    <div className="team-chat-file" ref={card}>
      <div className="team-chat-file-card">
        {image && !openFilePreview ? (
          <ImagePreviewDialog
            name={info.name}
            trigger={trigger}
            onOpenChange={(open) => {
              if (open) setRequested(true);
            }}
          >
            {imageError ? (
              <div role="alert">
                <p>{imageError}</p>
                <Button className="secondary" onClick={() => setAttempt((value) => value + 1)}>
                  {t("重试", "Retry")}
                </Button>
              </div>
            ) : thumbnail ? (
              <img src={thumbnail} alt={info.name} />
            ) : (
              <p role="status">{t("正在加载图片…", "Loading image…")}</p>
            )}
          </ImagePreviewDialog>
        ) : (
          trigger
        )}
        <Button
          className="icon-button team-chat-file-download"
          loading={downloading}
          aria-label={t("下载 {0}", "Download {0}", info.name)}
          onClick={() => void download()}
        >
          <Download size={15} aria-hidden="true" />
        </Button>
      </div>
      <MessageFeedback>{downloadError}</MessageFeedback>
    </div>
  );
}
