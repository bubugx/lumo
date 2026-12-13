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
        <strong>正在准备编辑器扩展</strong>
        {percent !== undefined && <span>{percent}%</span>}
      </div>
      <p>{extensionPreparationMessage(state?.stage, download)}</p>
      {downloading && (
        <progress
          aria-label="编辑器环境下载进度"
          max={download.total || undefined}
          value={download.total ? download.bytes : undefined}
        />
      )}
      <ol aria-label="编辑器扩展准备步骤">
        {extensionPreparationStages.map((item, index) => (
          <li
            key={item.id}
            data-state={index < step ? "complete" : index === step ? "current" : "pending"}
          >
            <span className="extension-preparation-tooltip-marker" aria-hidden="true">
              {index < step ? <Check size={12} /> : index + 1}
            </span>
            <span>{item.label}</span>
            <span>{index < step ? "已完成" : index === step ? "进行中" : "等待"}</span>
          </li>
        ))}
      </ol>
      <span className="extension-preparation-tooltip-time">已用时 {state?.elapsed ?? 0} 秒</span>
    </div>
  );
}
