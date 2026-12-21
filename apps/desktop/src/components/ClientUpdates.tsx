import { MessageFeedback } from "@lumo/ui";
import { Button as UiButton } from "@lumo/ui";
import { useState } from "react";
import { Download, RefreshCw, RotateCw, CheckCircle2, Loader2 } from "lucide-react";
import { Modal } from "./Modal";
import { desktop, errorText } from "../lib/bridge";
import { useClientUpdates, updateBusy } from "../lib/client-updates";
import { useHub } from "../lib/store";
import { sessionBusy } from "../lib/sessions";
import "../client-updates.less";

const labels = {
  idle: "检查是否有可用的新版本。",
  checking: "正在检查更新…",
  latest: "当前已是最新版本",
  available: "新版本已就绪，可以开始下载。",
  downloading: "正在下载更新…",
  verifying: "下载完成，正在校验签名…",
  ready: "下载和校验已完成，安装后将自动重启。",
  installing: "正在安装更新，即将重新启动…",
  error: "更新暂未完成，请重试。",
};
export function ClientUpdateEntry() {
  const { status, open } = useClientUpdates();
  if (!status.version || ["idle", "checking", "latest"].includes(status.phase)) return null;
  const downloading = ["downloading", "verifying"].includes(status.phase);
  const label = status.phase === "ready" ? "安装更新" : downloading ? "正在更新" : "下载更新";
  const progress = status.total
    ? Math.min(100, Math.round((status.downloaded / status.total) * 100))
    : undefined;
  return (
    <UiButton
      className="client-update-entry"
      title={`${label} · v${status.version}`}
      aria-label={`${label} v${status.version}`}
      onClick={open}
    >
      {downloading ? (
        <Loader2 className="spin" size={19} />
      ) : status.phase === "ready" ? (
        <RotateCw size={19} />
      ) : (
        <Download size={19} />
      )}
      <span>{downloading && progress !== undefined ? `${progress}%` : "更新"}</span>
      {!downloading && <i aria-hidden="true" />}
    </UiButton>
  );
}
export function ClientUpdateSettings() {
  const { status, check } = useClientUpdates();
  return (
    <section className="setting-section client-update-settings">
      <div className="settings-heading">
        <div>
          <h1>应用更新</h1>
          <p>当前版本 v{status.currentVersion}</p>
        </div>
      </div>
      <div className="client-update-setting-row">
        <div>
          <strong>{status.version ? `发现新版本 v${status.version}` : labels[status.phase]}</strong>
          <p>
            {desktop
              ? status.installBlocked?.message ||
                status.error ||
                (status.checkedAt
                  ? `上次检查：${new Date(status.checkedAt).toLocaleString("zh-CN")}`
                  : "启动时自动检查更新")
              : "浏览器预览不执行本机更新，请使用桌面客户端。"}
          </p>
        </div>
        <UiButton className="secondary" onClick={() => void check(true)}>
          {status.version ? "查看更新" : "检查更新"}
          <RefreshCw size={14} />
        </UiButton>
      </div>
    </section>
  );
}
export function ClientUpdateDialog() {
  const { status, opened, close, check, download, install, discard } = useClientUpdates();
  const busyTasks = useHub((s) => s.sessions.filter(sessionBusy).length);
  const [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState("");
  if (!opened) return null;
  const busy = updateBusy(status.phase);
  const progress = status.total
    ? Math.min(100, Math.round((status.downloaded / status.total) * 100))
    : undefined;
  const downloading = ["downloading", "verifying"].includes(status.phase);
  const installBlocked = status.phase === "ready" && status.installBlocked;
  return (
    <Modal title={status.version ? `Lumo v${status.version}` : "检查应用更新"} onClose={close}>
      <div className="client-update-dialog">
        <div className="client-update-summary">
          {busy ? (
            <Loader2 className="spin" size={25} />
          ) : status.phase === "latest" ? (
            <CheckCircle2 size={25} />
          ) : (
            <Download size={25} />
          )}
          <div>
            <strong>
              {installBlocked ? "更新包已下载并校验，等待安装。" : labels[status.phase]}
            </strong>
            <p>
              当前版本 v{status.currentVersion}
              {status.version && ` → v${status.version}`}
            </p>
          </div>
        </div>
        {status.notes && (
          <div className="client-update-notes">
            <h3>本次更新</h3>
            <p>{status.notes}</p>
          </div>
        )}
        {downloading && (
          <div className="client-update-progress">
            <progress
              aria-label="客户端下载进度"
              value={status.total ? status.downloaded : undefined}
              max={status.total || 1}
            />
            <span>
              {(status.downloaded / 1048576).toFixed(1)} MB
              {status.total ? ` / ${(status.total / 1048576).toFixed(1)} MB · ${progress}%` : ""}
            </span>
          </div>
        )}
        {!installBlocked && (status.error || saveError) && (
          <MessageFeedback>{saveError || status.error}</MessageFeedback>
        )}
        {status.phase === "ready" && (
          <p className="client-update-hint" role={installBlocked ? "status" : undefined}>
            {installBlocked
              ? installBlocked.message
              : busyTasks
                ? `还有 ${busyTasks} 个任务进行中，请等任务结束后安装。`
                : "安装将保存会话并关闭应用及终端，然后自动重启。"}
          </p>
        )}
        <div className="client-update-actions">
          {status.phase === "ready" && (
            <UiButton className="secondary" disabled={saving} onClick={() => void discard()}>
              删除下载缓存
            </UiButton>
          )}
          <UiButton
            className="secondary"
            disabled={status.phase === "installing" || saving}
            onClick={close}
          >
            {downloading ? "后台下载" : status.phase === "latest" ? "完成" : "稍后"}
          </UiButton>
          {status.phase === "ready" ? (
            <UiButton
              className="primary"
              disabled={Boolean(busyTasks) || saving || !!installBlocked}
              loading={saving}
              onClick={async () => {
                setSaving(true);
                setSaveError("");
                try {
                  if (useHub.getState().sessions.some(sessionBusy))
                    throw new Error("仍有任务进行中，请完成后再更新。");
                  await useHub.getState().save();
                  await install();
                } catch (error) {
                  setSaveError(errorText(error));
                } finally {
                  setSaving(false);
                }
              }}
            >
              <RotateCw size={15} />
              {saving ? "正在保存…" : "安装并重启"}
            </UiButton>
          ) : (
            !busy &&
            status.phase !== "latest" && (
              <UiButton
                className="primary"
                onClick={() => void (status.version ? download() : check(true))}
              >
                {status.version ? <Download size={15} /> : <RefreshCw size={15} />}
                {status.version ? (status.phase === "error" ? "重新下载" : "下载更新") : "重新检查"}
              </UiButton>
            )
          )}
        </div>
      </div>
    </Modal>
  );
}
