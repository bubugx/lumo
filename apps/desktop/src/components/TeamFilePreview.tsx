import { Button, MessageFeedback } from "@lumo/ui";
import { Download } from "lucide-react";
import { Suspense, createContext, lazy, useEffect, useRef, useState } from "react";
import { decodeTeamChatFile } from "@lumo/protocol/team-chat";
import { errorText } from "../lib/bridge";
import { t } from "../lib/i18n";
import type { TeamFileSource } from "../lib/tool-dock";
import { PanelLoading } from "./PanelLoading";

const SourcePreview = lazy(() =>
  import("./SourceWorkbench").then(({ SourcePreview }) => ({ default: SourcePreview })),
);

export async function downloadTeamFile(file: Pick<TeamFileSource, "name" | "readAsset">) {
  const { data } = await file.readAsset();
  const url = URL.createObjectURL(
    new Blob([decodeTeamChatFile(data)], { type: "application/octet-stream" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const OpenTeamFilePreview = createContext<((file: TeamFileSource) => void) | undefined>(
  undefined,
);

export function TeamFilePreview({
  file,
  visible,
  close,
}: {
  file: TeamFileSource;
  visible: boolean;
  close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (visible) panel.current?.focus({ preventScroll: true });
  }, [file, visible]);

  async function download() {
    setDownloading(true);
    setError("");
    try {
      await downloadTeamFile(file);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <section
      className="team-attachment-viewer"
      aria-label={t("文件预览", "File preview")}
      ref={panel}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <Suspense fallback={<PanelLoading label={t("正在加载文件预览…", "Loading file preview…")} />}>
        <SourcePreview
          selected={file}
          visible={visible}
          attachment={{
            readAsset: file.readAsset,
            actions: (
              <Button
                className="icon-button"
                aria-label={t("下载 {0}", "Download {0}", file.name)}
                loading={downloading}
                onClick={() => void download()}
              >
                <Download size={15} aria-hidden="true" />
              </Button>
            ),
          }}
        />
      </Suspense>
      <MessageFeedback>{error}</MessageFeedback>
    </section>
  );
}
