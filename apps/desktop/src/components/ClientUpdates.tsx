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
import { useClientUpdates, updateBusy } from "../lib/client-updates";
import { setComputerScope, useComputerWorkspace } from "../lib/computer-workspace";
import { openSearchTarget } from "../lib/search-navigation";
import { useHub } from "../lib/store";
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
  const opened = useClientUpdates((state) => state.opened);
  return opened ? <OpenClientUpdateDialog /> : null;
}

function OpenClientUpdateDialog() {
  const { status, close, check, download, install, discard } = useClientUpdates();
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
      title={status.version ? `Lumo v${status.version}` : "检查应用更新"}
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
        {ready && (
          <section className="client-update-tasks" aria-labelledby="client-update-tasks-title">
            <div className="client-update-tasks-heading">
              <h3 id="client-update-tasks-title">本机任务</h3>
              <RefreshButton
                className="secondary"
                loading={taskCheck.checking}
                disabled={saving}
                onRefresh={refreshTasks}
              >
                刷新检测
              </RefreshButton>
            </div>
            {sessionIds?.length ? (
              <details className="client-update-task-details">
                <summary>
                  <span role="status">
                    本机有 {sessionIds.length} 个会话正在执行任务，请结束后再安装。
                  </span>
                  <ChevronDown size={15} aria-hidden="true" />
                </summary>
                <ul className="client-update-task-list">
                  {sessionIds.map((id, index) => {
                    const session = sessions[index];
                    const name = session?.name || `会话 ${id}`;
                    const workspace = workspaces.find((item) => item.id === session?.workspaceId);
                    return (
                      <li key={id}>
                        <div className="client-update-task-label">
                          <strong title={name}>{name}</strong>
                          {workspace && <span title={workspace.name}>{workspace.name}</span>}
                        </div>
                        <UiButton
                          className="secondary"
                          aria-label={`打开会话 ${name}`}
                          disabled={saving || !session}
                          onClick={() => {
                            const scope = useComputerWorkspace.getState().scopes.sessions;
                            if (scope !== "local" && scope !== "all")
                              setComputerScope("sessions", "local", { keepSession: true });
                            openSearchTarget({ kind: "session", id });
                            close();
                          }}
                        >
                          {session ? "打开会话" : "等待会话同步"}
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
                  ? `本机任务检测失败，请刷新重试。${taskCheck.error}`
                  : sessionIds
                    ? "本机没有正在执行的任务。"
                    : "正在检测本机任务…"}
              </p>
            )}
            {installBlocked ? (
              <p className="client-update-hint" role="status">
                {installBlocked.message}
              </p>
            ) : sessionIds?.length === 0 ? (
              <p className="client-update-hint">安装将保存会话并关闭应用及终端，然后自动重启。</p>
            ) : null}
          </section>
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
