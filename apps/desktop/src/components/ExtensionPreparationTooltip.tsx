import { t as translate } from "../lib/i18n";
import { Check } from "lucide-react";
import {
  extensionPreparationMessage,
  extensionPreparationStages,
  type ExtensionEditorState,
} from "../lib/editor-extensions";

export function ExtensionPreparationTooltip({ state }: { state?: ExtensionEditorState }) {
  const step = Math.max(
    0,
    extensionPreparationStages.findIndex((item) => item.id === state?.stage),
  );
  const download = state?.download;
  const downloading = step === 0 && download?.phase === "download";
  const percent =
    downloading && download.total
      ? Math.min(100, Math.floor((download.bytes / download.total) * 100))
      : undefined;
  return (
    <div className="extension-preparation-tooltip">
      <div className="extension-preparation-tooltip-heading">
        <strong>{translate("正在准备编辑器扩展", "Preparing editor extension")}</strong>
        {percent !== undefined && <span>{percent}%</span>}
      </div>
      <p>{extensionPreparationMessage(state?.stage, download)}</p>
      {downloading && (
        <progress
          aria-label={translate("编辑器环境下载进度", "ExtensionPreparationTooltip Editor environment download progress")}
          max={download.total || undefined}
          value={download.total ? download.bytes : undefined}
        />
      )}
      <ol aria-label={translate("编辑器扩展准备步骤", "Editor Extension Preparation Step")}>
        {extensionPreparationStages.map((item, index) => (
          <li
            key={item.id}
            data-state={index < step ? "complete" : index === step ? "current" : "pending"}
          >
            <span className="extension-preparation-tooltip-marker" aria-hidden="true">
              {index < step ? <Check size={12} /> : index + 1}
            </span>
            <span>{item.label}</span>
            <span>
              {index < step
                ? translate("已完成", "Done")
                : index === step
                  ? translate("进行中", "In progress")
                  : translate("等待", "Waiting")}
            </span>
          </li>
        ))}
      </ol>
      <span className="extension-preparation-tooltip-time">
        {translate("已用时 ", "Used ")}
        {state?.elapsed ?? 0}
        {translate(" 秒", " Seconds")}
      </span>
    </div>
  );
}
