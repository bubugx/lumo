import { teamCall, useTeamComputer } from "../lib/computer-teams";
import { Button } from "@lumo/ui";
import { Download, File, Image } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  decodeTeamChatFile,
  teamChatFilePreviewKind,
  type TeamChatFile as FileSpec,
} from "@lumo/protocol/team-chat";
import { errorText } from "../lib/bridge";
import { t, useLocale } from "../lib/i18n";
import { Modal } from "./Modal";

const PdfPreview = lazy(() =>
  import("./ArtifactPreview").then(({ PDFPreview }) => ({ default: PDFPreview })),
);

export function TeamChatFile({
  teamId,
  messageId,
  info,
  file,
}: {
  teamId: string;
  messageId: string;
  info: FileSpec;
  file: number;
}) {
  const locale = useLocale();
  const deviceId = useTeamComputer();
  const kind = teamChatFilePreviewKind(info);
  const image = kind === "image";
  const [asset, setAsset] = useState<{ bytes: Uint8Array<ArrayBuffer>; url: string }>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const active = useRef<typeof asset>(undefined);
  const request = useRef<Promise<typeof asset>>(undefined);
  const load = useCallback(() => {
    if (active.current) return Promise.resolve(active.current);
    if (request.current) return request.current;
    setBusy(true);
    setError("");
    request.current = teamCall<string>(deviceId, "team_chat_file", {
      teamId,
      messageId,
      file,
    })
      .then((encoded) => {
        if (!mounted.current) return;
        const bytes = decodeTeamChatFile(encoded);
        const type = image ? info.mime : "application/octet-stream";
        const result = { bytes, url: URL.createObjectURL(new Blob([bytes], { type })) };
        active.current = result;
        setAsset(result);
        return result;
      })
      .catch((reason) => {
        if (mounted.current) setError(errorText(reason));
        return undefined;
      })
      .finally(() => {
        request.current = undefined;
        if (mounted.current) setBusy(false);
      });
    return request.current;
  }, [deviceId, teamId, messageId, file, info.mime, image]);

  useEffect(() => {
    mounted.current = true;
    const observer =
      image && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) return;
            observer?.disconnect();
            void load();
          })
        : undefined;
    if (observer && card.current) observer.observe(card.current);
    else if (image) void load();
    return () => {
      observer?.disconnect();
      mounted.current = false;
      if (active.current) URL.revokeObjectURL(active.current.url);
      active.current = undefined;
    };
  }, [load, image]);

  function preview() {
    setOpen(true);
    if (kind !== "unsupported") void load();
  }

  async function download() {
    const source = await load();
    if (!source || !mounted.current) return;
    const link = document.createElement("a");
    link.href = source.url;
    link.download = info.name;
    link.click();
  }

  const size = Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
    info.size < 1024 ? info.size : info.size / 1024,
  );
  const sizeLabel = `${size} ${info.size < 1024 ? "B" : "KB"}`;
  const previewLabel = t("预览 {0}", "Preview {0}", info.name);
  const downloadLabel = t("下载 {0}", "Download {0}", info.name);
  const loading = <p role="status">{t("正在加载文件预览…", "Loading file preview…")}</p>;
  return (
    <div className="team-chat-file" ref={card}>
      {image && asset && (
        <Button
          className="plain team-chat-image-trigger"
          aria-label={t("查看大图 {0}", "View full-size image {0}", info.name)}
          onClick={preview}
        >
          <img className="team-chat-image" src={asset.url} alt="" />
        </Button>
      )}
      <div className="team-chat-file-row">
        <Button
          className="plain team-chat-file-trigger"
          aria-label={previewLabel}
          onClick={preview}
        >
          <span className="team-chat-file-icon">
            {image ? <Image size={18} aria-hidden="true" /> : <File size={18} aria-hidden="true" />}
          </span>
          <span className="team-chat-file-label">
            <strong title={info.name}>{info.name}</strong>
            <small>{sizeLabel}</small>
          </span>
        </Button>
        <Button
          className="icon-button"
          loading={busy}
          aria-label={downloadLabel}
          onClick={() => void download()}
        >
          <Download size={15} aria-hidden="true" />
        </Button>
      </div>
      {!open && error && <div role="alert">{error}</div>}
      {open && (
        <Modal title={info.name} className="team-chat-preview-modal" onClose={() => setOpen(false)}>
          <div className="team-chat-preview-content">
            {kind === "unsupported" ? (
              <div className="team-chat-preview-info">
                <File size={32} aria-hidden="true" />
                <p>{sizeLabel}</p>
                <p>
                  {t("此格式暂不支持在线预览。", "This format does not support inline preview.")}
                </p>
                {error && <p role="alert">{error}</p>}
              </div>
            ) : error ? (
              <div className="team-chat-preview-info" role="alert">
                <p>{error}</p>
                <Button className="secondary" onClick={() => void load()}>
                  {t("重试", "Retry")}
                </Button>
              </div>
            ) : !asset ? (
              loading
            ) : kind === "image" ? (
              <img src={asset.url} alt={info.name} />
            ) : kind === "pdf" ? (
              <Suspense fallback={loading}>
                <PdfPreview data={asset.bytes} />
              </Suspense>
            ) : (
              <pre>{new TextDecoder().decode(asset.bytes)}</pre>
            )}
          </div>
          <div className="modal-actions">
            <Button
              className="secondary"
              loading={busy}
              aria-label={downloadLabel}
              onClick={() => void download()}
            >
              <Download size={15} aria-hidden="true" /> {t("下载", "Download")}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
