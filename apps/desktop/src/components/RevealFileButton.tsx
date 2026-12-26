import { t as translate } from "../lib/i18n";
import { ToolIconButton } from "./Tooltip";
import { FolderOpen } from "lucide-react";
import { call, desktop, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";

export function RevealFileButton({
  cwd,
  path,
  sessionId,
  attachmentId,
}: {
  cwd?: string;
  path?: string;
  sessionId?: string;
  attachmentId?: string;
}) {
  if (!desktop || (!path && !(sessionId && attachmentId))) return null;
  return (
    <ToolIconButton
      type="button"
      className="icon-button"
      tooltip={translate("在文件夹中显示", "Show in folder")}
      aria-label={translate("在文件夹中显示", "Show in folder")}
      onClick={() =>
        void (async () => {
          if (attachmentId) {
            await useHub.getState().save();
            await call("reveal_chat_attachment", { sessionId, attachmentId });
          } else await call("reveal_workspace_file", { cwd: cwd || "", path });
        })().catch((e) => useHub.getState().notify(errorText(e)))
      }
    >
      <FolderOpen size={15} aria-hidden="true" />
    </ToolIconButton>
  );
}
