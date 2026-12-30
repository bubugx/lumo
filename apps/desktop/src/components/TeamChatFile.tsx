import { teamCall, useTeamComputer } from "../lib/computer-teams";
import { Button } from "@lumo/ui";
import { Download, File, Image } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TeamChatFile as FileSpec } from "@lumo/protocol/team-chat";
import { errorText } from "../lib/bridge";
import { t, useLocale } from "../lib/i18n";

const previewMimes = ["image/png", "image/jpeg", "image/webp", "image/gif"];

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
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const activeUrl = useRef("");
  const previewable = previewMimes.includes(info.mime);
  const load = useCallback(async () => {
    if (activeUrl.current) return activeUrl.current;
    if (inFlight.current) return "";
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const encoded = await teamCall<string>(deviceId, "team_chat_file", {
        teamId,
        messageId,
        file,
      });
      if (!mounted.current) return "";
      const buffer = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
      const next = URL.createObjectURL(
        new Blob([buffer], { type: previewable ? info.mime : "application/octet-stream" }),
      );
      activeUrl.current = next;
      if (previewable) setUrl(next);
      return next;
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
      return "";
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [deviceId, teamId, messageId, file, info.mime, previewable]);

  useEffect(() => {
    mounted.current = true;
    const observer =
      previewable && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(([entry]) => {
            if (!entry.isIntersecting) return;
            observer?.disconnect();
            void load();
          })
        : undefined;
    if (observer && card.current) observer.observe(card.current);
    else if (previewable) void load();
    return () => {
      observer?.disconnect();
      mounted.current = false;
      if (activeUrl.current) URL.revokeObjectURL(activeUrl.current);
      activeUrl.current = "";
    };
  }, [load, previewable]);

  async function download() {
    const source = await load();
    if (!source) return;
    const link = document.createElement("a");
    link.href = source;
    link.download = info.name;
    link.click();
  }

  const size = Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
    info.size < 1024 ? info.size : info.size / 1024,
  );
  return (
    <div className="team-chat-file" ref={card}>
      {url && <img className="team-chat-image" src={url} alt={info.name} />}
      <div className="team-chat-file-row">
        <span className="team-chat-file-icon">
          {previewable ? (
            <Image size={18} aria-hidden="true" />
          ) : (
            <File size={18} aria-hidden="true" />
          )}
        </span>
        <div className="team-chat-file-label">
          <strong title={info.name}>{info.name}</strong>
          <small>
            {size} {info.size < 1024 ? "B" : "KB"}
          </small>
        </div>
        {previewable && error && (
          <Button className="plain" onClick={() => void load()}>
            {t("重试", "Retry")}
          </Button>
        )}
        <Button
          className="icon-button"
          disabled={busy}
          aria-label={t("下载 {0}", "Download {0}", info.name)}
          onClick={() => void download()}
        >
          <Download size={15} />
        </Button>
      </div>
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
