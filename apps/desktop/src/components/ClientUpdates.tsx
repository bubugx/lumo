import { getLocale, t as translate } from "../lib/i18n";
import { Button as UiButton, MessageFeedback } from "@lumo/ui";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Download,
  Loader2,
  RefreshCw,
  RotateCw,
} from "lucide-react";
import { Modal } from "./Modal";
import { RefreshButton } from "./RefreshButton";
import { call, desktop, errorText } from "../lib/bridge";
import { clientUpdateError, useClientUpdates, updateBusy } from "../lib/client-updates";
import { setComputerScope, useComputerWorkspace } from "../lib/computer-workspace";
import { openSearchTarget } from "../lib/search-navigation";
import { useHub } from "../lib/store";
import "../client-updates.less";

const labels = {
  get idle() {
    return translate("检查是否有可用的新版本。", "Checks if a new version is available.");
  },
  get checking() {
    return translate("正在检查更新…", "Checking for updates…");
  },
  get latest() {
    return translate("当前已是最新版本", "The current version is the latest");
  },
  get available() {
    return translate(
      "新版本已就绪，可以开始下载。",
      "The new version is ready. Downloading can begin.",
    );
  },
  get downloading() {
    return translate("正在下载更新…", "Downloading update…");
  },
  get verifying() {
    return translate("下载完成，正在校验签名…", "Download complete. Verifying signature...");
  },
  get ready() {
    return translate(
      "下载和校验已完成，安装后将自动重启。",
      "Download and verification complete. Lumo will restart after installation.",
    );
  },
  get installing() {
    return translate(
      "正在安装更新，即将重新启动…",
      "Installing the update. Lumo will restart shortly…",
    );
  },
  get error() {
    return translate("更新暂未完成，请重试。", "The update is not yet complete, please try again.");
  },
};
export function ClientUpdateEntry() {
  const { status, open } = useClientUpdates();
  if (!status.version || ["idle", "checking", "latest"].includes(status.phase)) return null;
  const downloading = ["downloading", "verifying"].includes(status.phase);
  const label =
    status.phase === "ready"
      ? translate("安装更新", "Install update")
      : downloading
        ? translate("正在更新", "Updating")
        : translate("下载更新", "Download Update");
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
      <span>
        {downloading && progress !== undefined ? `${progress}%` : translate("更新", "Update")}
      </span>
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
          <h1>{translate("应用更新", "Updates")}</h1>
          <p>
            {translate("当前版本 v", "Current version v")}
            {status.currentVersion}
          </p>
        </div>
      </div>
      <div className="client-update-setting-row">
        <div>
          <strong>
            {status.version
              ? translate("发现新版本 v{0}", "New version found v {0}", status.version)
              : labels[status.phase]}
          </strong>
          <p>
            {desktop
              ? clientUpdateError(status.installBlocked?.message || status.error) ||
                (status.checkedAt
                  ? translate(
                      "上次检查：{0}",
                      "Last Check: {0}",
                      new Date(status.checkedAt).toLocaleString(getLocale()),
                    )
                  : translate("启动时自动检查更新", "Auto-check for Updates at Startup"))
              : translate(
                  "浏览器预览不执行本机更新，请使用桌面客户端。",
                  "Browser preview does not execute local updates, please use the desktop client.",
                )}
          </p>
        </div>
        <UiButton className="secondary" onClick={() => void check(true)}>
          {status.version
            ? translate("查看更新", "View update")
            : translate("检查更新", "Check Updates")}
          <RefreshCw size={14} />
        </UiButton>
      </div>
    </section>
  );
}
export function ClientUpdateDialog() {
  const opened = useClientUpdates((state) => state.opened);
  return opened ? <OpenClientUpdateDialog /> : null;
}

function OpenClientUpdateDialog() {
  const { status, includeBeta, close, check, download, install, discard } = useClientUpdates();
  const [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState("");
  const [taskCheck, setTaskCheck] = useState<{
    checking: boolean;
    sessionIds?: string[];
    error?: string;
  }>({ checking: true });
  const checkRequest = useRef(0);
  const ready = status.phase === "ready";
  const refreshTasks = useCallback(async () => {
    const request = ++checkRequest.current;
    setTaskCheck((previous) => ({ ...previous, checking: true, error: undefined }));
    try {
      const sessionIds = await call<string[]>("client_update_active_sessions");
      if (request === checkRequest.current) setTaskCheck({ checking: false, sessionIds });
    } catch (error) {
      if (request === checkRequest.current)
        setTaskCheck({ checking: false, error: errorText(error) });
    }
  }, []);
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    const refresh = () => {
      if (!disposed) void refreshTasks();
    };
    const subscription = listen("client-update-runs-changed", refresh, { target: "main" }).catch(
      () => undefined,
    );
    void subscription.then(refresh);
    return () => {
      disposed = true;
      checkRequest.current++;
      void subscription.then((unlisten) => unlisten?.());
    };
  }, [ready, refreshTasks]);
  const { sessionIds } = taskCheck;
  const sessions = useHub(
    useShallow((state) => sessionIds?.map((id) => state.sessions.find((s) => s.id === id)) ?? []),
  );
  const workspaces = useHub((state) => state.workspaces);
  const busy = updateBusy(status.phase);
  const progress = status.total
    ? Math.min(100, Math.round((status.downloaded / status.total) * 100))
    : undefined;
  const downloading = ["downloading", "verifying"].includes(status.phase);
  const installBlocked = status.phase === "ready" && status.installBlocked;
  return (
    <Modal
      title={
        status.version
          ? `Lumo v${status.version}`
          : translate("检查应用更新", "Check Application Updates")
      }
      onClose={() => {
        if (!saving) close();
      }}
    >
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
              {installBlocked
                ? translate(
                    "更新包已下载并校验，等待安装。",
                    "Update package downloaded and verified pending installation.",
                  )
                : status.phase === "latest" && !includeBeta
                  ? translate("暂无可用的正式版更新", "No stable updates available")
                  : labels[status.phase]}
            </strong>
            <p>
              {translate("当前版本 v", "Current version v")}
              {status.currentVersion}
              {status.version && ` → v${status.version}`}
            </p>
          </div>
        </div>
        <div className="setting-row client-update-channel">
          <div>
            <strong id="client-update-beta-label">
              {translate("包含 Beta 预览版", "Include beta releases")}
            </strong>
            <p id="client-update-beta-description">
              {translate(
                "开启后，启动和手动检查都会包含 Beta 预览版。",
                "Include beta releases in startup and manual update checks.",
              )}
            </p>
          </div>
          <UiButton
            role="switch"
            className={`toggle${includeBeta ? " on" : ""}`}
            aria-labelledby="client-update-beta-label"
            aria-describedby="client-update-beta-description"
            aria-checked={includeBeta}
            disabled={!desktop || busy || saving}
            onClick={() => void check(true, !includeBeta)}
          >
            <span />
          </UiButton>
        </div>
        {status.notes && (
          <div className="client-update-notes">
            <h3>{translate("本次更新", "Update")}</h3>
            <p>{status.notes}</p>
          </div>
        )}
        {downloading && (
          <div className="client-update-progress">
            <progress
              aria-label={translate("客户端下载进度", "Client Downloads Progress")}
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
          <MessageFeedback>{clientUpdateError(saveError || status.error)}</MessageFeedback>
        )}
        {ready && (
          <section className="client-update-tasks" aria-labelledby="client-update-tasks-title">
            <div className="client-update-tasks-heading">
              <h3 id="client-update-tasks-title">{translate("本机任务", "This computer tasks")}</h3>
              <RefreshButton
                className="secondary"
                loading={taskCheck.checking}
                disabled={saving}
                onRefresh={refreshTasks}
              >
                {translate("刷新检测", "Refresh detection")}
              </RefreshButton>
            </div>
            {sessionIds?.length ? (
              <details className="client-update-task-details">
                <summary>
                  <span role="status">
                    {translate("本机有 ", "This machine has ")}
                    {sessionIds.length}
                    {translate(
                      " 个会话正在执行任务，请结束后再安装。",
                      " One session is on assignment and will be installed at the end of the session.",
                    )}
                  </span>
                  <ChevronDown size={15} aria-hidden="true" />
                </summary>
                <ul className="client-update-task-list">
                  {sessionIds.map((id, index) => {
                    const session = sessions[index];
                    const name = session?.name || translate("会话 {0}", "Sessions {0}", id);
                    const workspace = workspaces.find((item) => item.id === session?.workspaceId);
                    return (
                      <li key={id}>
                        <div className="client-update-task-label">
                          <strong title={name}>{name}</strong>
                          {workspace && <span title={workspace.name}>{workspace.name}</span>}
                        </div>
                        <UiButton
                          className="secondary"
                          aria-label={translate("打开会话 {0}", "Open Session {0}", name)}
                          disabled={saving || !session}
                          onClick={() => {
                            const scope = useComputerWorkspace.getState().scopes.sessions;
                            if (scope !== "local" && scope !== "all")
                              setComputerScope("sessions", "local", { keepSession: true });
                            openSearchTarget({ kind: "session", id });
                            close();
                          }}
                        >
                          {session
                            ? translate("打开会话", "Open session")
                            : translate("等待会话同步", "Waiting for session sync")}
                          {session && <ArrowUpRight size={14} />}
                        </UiButton>
                      </li>
                    );
                  })}
                </ul>
              </details>
            ) : (
              <p className="client-update-hint" role="status">
                {taskCheck.error
                  ? translate(
                      "本机任务检测失败，请刷新重试。{0}",
                      "Local task detection failed, please refresh and retry. {0}",
                      taskCheck.error,
                    )
                  : sessionIds
                    ? translate(
                        "本机没有正在执行的任务。",
                        "There are no ongoing tasks on this computer.",
                      )
                    : translate("正在检测本机任务…", "Testing for host task...")}
              </p>
            )}
            {installBlocked ? (
              <p className="client-update-hint" role="status">
                {clientUpdateError(installBlocked.message)}
              </p>
            ) : sessionIds?.length === 0 ? (
              <p className="client-update-hint">
                {translate(
                  "安装将保存会话并关闭应用及终端，然后自动重启。",
                  "Installation saves sessions and closes Lumo and its terminals. Lumo then restarts automatically.",
                )}
              </p>
            ) : null}
          </section>
        )}
        <div className="client-update-actions">
          {status.phase === "ready" && (
            <UiButton className="secondary" disabled={saving} onClick={() => void discard()}>
              {translate("删除下载缓存", "Remove Download Cache")}
            </UiButton>
          )}
          <UiButton
            className="secondary"
            disabled={status.phase === "installing" || saving}
            onClick={close}
          >
            {downloading
              ? translate("后台下载", "Backstage Download")
              : status.phase === "latest"
                ? translate("完成", "Done")
                : translate("稍后", "Later")}
          </UiButton>
          {status.phase === "ready" ? (
            <UiButton
              className="primary"
              disabled={
                !sessionIds ||
                !!sessionIds.length ||
                taskCheck.checking ||
                saving ||
                !!installBlocked
              }
              loading={saving}
              onClick={async () => {
                setSaving(true);
                setSaveError("");
                try {
                  await useHub.getState().save();
                  const deferred = await install();
                  if (deferred) {
                    setTaskCheck({ checking: false, sessionIds: deferred.activeSessionIds });
                    void refreshTasks();
                  }
                } catch (error) {
                  setSaveError(errorText(error));
                } finally {
                  setSaving(false);
                }
              }}
            >
              <RotateCw size={15} />
              {saving
                ? translate("正在保存…", "Saving…")
                : translate("安装并重启", "Install and restart")}
            </UiButton>
          ) : (
            !busy && (
              <UiButton
                className="primary"
                onClick={() => void (status.version ? download() : check(true))}
              >
                {status.version ? <Download size={15} /> : <RefreshCw size={15} />}
                {status.version
                  ? status.phase === "error"
                    ? translate("重新下载", "Redownload")
                    : translate("下载更新", "Download Update")
                  : translate("重新检查", "Recheck")}
              </UiButton>
            )
          )}
        </div>
      </div>
    </Modal>
  );
}
