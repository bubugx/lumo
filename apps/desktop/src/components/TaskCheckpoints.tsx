import { t as translate } from "../lib/i18n";
import { ToolIconButton } from "./Tooltip";
import { RefreshButton } from "./RefreshButton";
import { Empty, Button as UiButton } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { FileDiff, FileWarning, History, Loader2, Undo2, X } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, errorText } from "../lib/bridge";
import { useOverlayScope } from "../lib/overlay-scope";
import type { CheckpointFilePreview } from "../lib/file-preview";
import { WorkspaceCode } from "./WorkspaceCode";
import { CheckpointRestore } from "./CheckpointRestore";
import { syncHostProjection } from "../lib/store";
import "../checkpoints.less";

interface Checkpoint {
  phase: "before" | "after";
  state: "captured" | "unavailable";
  reason?: string;
}
interface Change {
  path: string;
  status: "added" | "deleted" | "modified";
}
interface FilePreflight {
  fingerprint: string;
  fileReady: boolean;
  conversationReady: boolean;
  conversationReason?: string;
  indexChanged: boolean;
  conflicts: { path?: string; kind: string; reason: string }[];
}

type CheckpointView =
  | { kind: "loading" }
  | { kind: "empty"; title: string; description?: string }
  | { kind: "error"; description: string }
  | { kind: "ready"; changes: Change[] };

const changeLabels = {
  get added() {
    return translate("新增", "New");
  },
  get deleted() {
    return translate("删除", "Delete");
  },
  get modified() {
    return translate("修改", "Modify");
  },
};
const worktreeRequests = new Map<string, Promise<boolean>>();

function gitWorktree(cwd: string) {
  let request = worktreeRequests.get(cwd);
  if (!request) {
    request = call<{ repository: boolean }>("project_git_info", { cwd })
      .then((info) => info?.repository === true)
      .catch(() => false)
      .finally(() => worktreeRequests.delete(cwd));
    worktreeRequests.set(cwd, request);
  }
  return request;
}

export function TaskCheckpoints({
  cwd,
  sessionId,
  runId,
  undo = false,
}: {
  cwd: string;
  sessionId: string;
  runId: string;
  undo?: boolean;
}) {
  const [worktree, setWorktree] = useState<string>();
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    const refresh = async () => {
      const available = await gitWorktree(cwd);
      if (active) setWorktree(available ? cwd : undefined);
    };
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("lumo:project-git-change", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("lumo:project-git-change", refresh);
    };
  }, [cwd]);
  if (!desktop || worktree !== cwd)
    return undo ? (
      <UiButton
        className="message-change-undo"
        disabled
        title={translate(
          "撤销需要本机 Git 文件检查点",
          "Undo requires a local Git file checkpoint",
        )}
      >
        <Undo2 size={14} aria-hidden="true" />
        {translate("撤销", "Undo")}
      </UiButton>
    ) : null;
  return (
    <CheckpointDialog
      key={JSON.stringify([cwd, sessionId, runId])}
      sessionId={sessionId}
      runId={runId}
      undo={undo}
    />
  );
}

function CheckpointDialog({
  sessionId,
  runId,
  undo,
}: {
  sessionId: string;
  runId: string;
  undo: boolean;
}) {
  const scope = useOverlayScope();
  const [open, setOpen] = useState(false);
  const [generation, refresh] = useState(0);
  const [view, setView] = useState<CheckpointView>({ kind: "loading" });
  const [selected, select] = useState("");
  const [file, setFile] = useState<CheckpointFilePreview>();
  const [fileError, setFileError] = useState<{ path: string; reason: string }>();
  const [preflight, setPreflight] = useState<FilePreflight>();
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [conflictLimit, setConflictLimit] = useState(10);
  const checkEpoch = useRef(0);
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");
  const changes = view.kind === "ready" ? view.changes : undefined;
  const currentFile = file?.path === selected ? file : undefined;
  const currentFileError = fileError?.path === selected ? fileError.reason : undefined;
  const ready = !!preflight?.fileReady && preflight.conversationReady;
  const updateOpen = (value: boolean) => {
    setOpen(value);
    if (value) setView({ kind: "loading" });
  };
  useEffect(() => {
    if (!open) return;
    const update = () => setDark(document.documentElement.dataset.theme === "dark");
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, [open]);
  useEffect(() => {
    setOpen(false);
  }, [scope]);
  useEffect(() => {
    checkEpoch.current += 1;
    setPreflight(undefined);
    setCheckError("");
    setChecking(false);
    setConflictLimit(10);
    return () => {
      checkEpoch.current += 1;
    };
  }, [open, generation, sessionId, runId, scope]);
  const checkFiles = async () => {
    const epoch = ++checkEpoch.current;
    setChecking(true);
    setCheckError("");
    setPreflight(undefined);
    setConflictLimit(10);
    try {
      await syncHostProjection();
      const result = await call<FilePreflight>("task_checkpoint_preflight", {
        sessionId,
        runId,
      });
      if (checkEpoch.current === epoch) setPreflight(result);
    } catch (error) {
      if (checkEpoch.current === epoch) setCheckError(errorText(error));
    } finally {
      if (checkEpoch.current === epoch) setChecking(false);
    }
  };
  useEffect(() => {
    if (!open) return;
    const unlisten = listen<{ sessionId: string; runId: string }>(
      "task-checkpoints-changed",
      ({ payload }) => {
        if (payload.sessionId === sessionId && payload.runId === runId)
          refresh((value) => value + 1);
      },
    );
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, [open, sessionId, runId]);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setView({ kind: "loading" });
    void (async () => {
      const records = await call<Checkpoint[]>("task_checkpoint_list", {
        sessionId,
        runId,
      });
      if (!alive) return;
      const unavailable = records.filter((record) => record.state === "unavailable");
      if (unavailable.length) {
        const reason =
          unavailable[0].reason || translate("快照未保存。", "The snapshot is not saved.");
        const description = unavailable.every(
          (record) =>
            (record.reason || translate("快照未保存。", "The snapshot is not saved.")) === reason,
        )
          ? reason
          : unavailable
              .map(
                ({ phase, reason }) =>
                  `${phase === "before" ? translate("执行前", "Before implementation") : translate("执行后", "After implementation")} · ${reason || translate("快照未保存。", "The snapshot is not saved.")}`,
              )
              .join("\n");
        setView({
          kind: "empty",
          title: translate("检查点不可用", "Checkpoint Not Available"),
          description,
        });
        return;
      }
      if (!records.length) {
        setView({
          kind: "empty",
          title: translate("此轮没有检查点", "No checkpoint for this round"),
          description: translate(
            "历史任务不会补建快照。",
            "Historical tasks will not be supplemented with snapshots.",
          ),
        });
        return;
      }
      if (!records.some((record) => record.phase === "before")) {
        setView({
          kind: "empty",
          title: translate("缺少执行前快照", "Missing pre-implementation snapshot"),
          description: translate(
            "无法比较本轮的文件差异。",
            "Could not compare file changes from this run.",
          ),
        });
        return;
      }
      if (!records.some((record) => record.phase === "after")) {
        setView({
          kind: "empty",
          title: translate("执行后快照尚未就绪", "The snapshot is not ready after implementation."),
          description: translate("保存完成后会自动更新。", "Autoupdate when saving is complete."),
        });
        return;
      }
      const value = await call<{ changes: Change[] }>("task_checkpoint_preview", {
        sessionId,
        runId,
      });
      if (!alive) return;
      setView({ kind: "ready", changes: value.changes });
      select((path) =>
        value.changes.some((change) => change.path === path) ? path : value.changes[0]?.path || "",
      );
    })().catch((error) => {
      if (alive) setView({ kind: "error", description: errorText(error) });
    });
    return () => {
      alive = false;
    };
  }, [open, generation, sessionId, runId]);
  useEffect(() => {
    let alive = true;
    setFile(undefined);
    setFileError(undefined);
    if (!open || !changes?.length || !selected) return;
    void call<CheckpointFilePreview>("task_checkpoint_file", {
      sessionId,
      runId,
      path: selected,
    })
      .then((value) => {
        if (alive) setFile(value);
      })
      .catch((error) => {
        if (alive) setFileError({ path: selected, reason: errorText(error) });
      });
    return () => {
      alive = false;
    };
  }, [open, changes, selected, sessionId, runId]);
  const checkFeedback = checkError ? (
    <p className="checkpoint-preflight" role="alert">
      {checkError}
    </p>
  ) : preflight ? (
    <div className="checkpoint-preflight" role="status">
      {ready ? (
        <p>
          {preflight.indexChanged
            ? translate(
                "未发现冲突，可恢复文件和暂存区。",
                "If no conflict is detected, documents and storage areas can be restored.",
              )
            : translate(
                "文件和暂存区未发现冲突。",
                "No conflicts were detected in the files and the storage area.",
              )}
        </p>
      ) : (
        <>
          {!preflight.conversationReady && (
            <p>
              {preflight.conversationReason ||
                translate(
                  "无法核验会话的恢复位置。",
                  "Could not verify where this session will resume.",
                )}
            </p>
          )}
          {!!preflight.conflicts.length && (
            <>
              <p>
                {translate("发现 ", "Discover ")}
                {preflight.conflicts.length}
                {translate(
                  " 处文件或暂存区冲突。",
                  " Conflict of files or temporary storage areas.",
                )}
              </p>
              <ul>
                {preflight.conflicts.slice(0, conflictLimit).map((conflict, index) => (
                  <li key={`${conflict.kind}:${conflict.path || ""}:${index}`}>
                    {conflict.path && <span>{conflict.path}</span>}
                    {conflict.reason}
                  </li>
                ))}
              </ul>
              {preflight.conflicts.length > conflictLimit && (
                <UiButton
                  className="checkpoint-check"
                  onClick={() => setConflictLimit((value) => value + 10)}
                >
                  {translate("再显示 ", "Show again ")}
                  {Math.min(10, preflight.conflicts.length - conflictLimit)}
                  {translate(" 处冲突", " Conflict")}
                </UiButton>
              )}
            </>
          )}
        </>
      )}
    </div>
  ) : null;
  return (
    <Dialog.Root open={open} onOpenChange={updateOpen}>
      <Dialog.Trigger asChild>
        {undo ? (
          <UiButton
            className="message-change-undo"
            title={translate("检查本轮文件变更能否撤销", "Check whether this run can be undone")}
          >
            <Undo2 size={14} aria-hidden="true" />
            {translate("撤销", "Undo")}
          </UiButton>
        ) : (
          <UiButton
            className="copy-response"
            aria-label={translate("检查点", "Checkpoints")}
            title={translate(
              "查看本轮执行前后的文件检查点",
              "View the document check points before and after this round",
            )}
          >
            <History aria-hidden="true" />
            <span>{translate("检查点", "Checkpoints")}</span>
          </UiButton>
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade" />
        <Dialog.Content
          className={`modal checkpoint-modal${changes?.length ? "" : " checkpoint-modal--compact"}`}
        >
          <div className="modal-header">
            <div className="checkpoint-heading">
              <Dialog.Title>
                {undo
                  ? translate("撤销本轮文件变更", "Undo file changes from this run")
                  : translate("文件检查点", "File Checkpoint")}
              </Dialog.Title>
              <Dialog.Description className="checkpoint-description">
                {translate(
                  "对比执行前后的文件，包含同期其他改动。",
                  "The comparison of documents before and after implementation includes other changes during the same period.",
                )}
              </Dialog.Description>
            </div>
            <div className="checkpoint-header-actions">
              <RefreshButton
                title={translate("刷新检查点", "Refresh Checkpoints")}
                size={15}
                loading={view.kind === "loading"}
                onRefresh={() => refresh((value) => value + 1)}
              />
              <Dialog.Close asChild>
                <ToolIconButton
                  className="icon-button"
                  tooltip={translate("关闭检查点", "Close Checkpoint")}
                >
                  <X size={17} aria-hidden="true" />
                </ToolIconButton>
              </Dialog.Close>
            </div>
          </div>
          {view.kind === "loading" ? (
            <div className="checkpoint-loading" role="status">
              <Loader2 size={16} className="spin" aria-hidden="true" />
              {translate("正在读取检查点", "Reading checkpoint")}
            </div>
          ) : view.kind === "error" || view.kind === "empty" ? (
            <Empty
              className="checkpoint-empty"
              size="compact"
              role={view.kind === "error" ? "alert" : "status"}
              image={view.kind === "error" ? <FileWarning /> : <History />}
              title={
                view.kind === "error"
                  ? translate("无法读取检查点", "Could not read checkpoint")
                  : view.title
              }
              description={view.description}
            />
          ) : (
            <>
              {view.changes.length ? (
                <div className="checkpoint-workspace">
                  <nav aria-label={translate("检查点变更文件", "Checkpoint change file")}>
                    <div className="checkpoint-file-count">
                      {translate(
                        "{0} 个文件变更",
                        view.changes.length === 1 ? "{0} file change" : "{0} file changes",
                        view.changes.length,
                      )}
                    </div>
                    {view.changes.map((change) => (
                      <UiButton
                        key={change.path}
                        aria-pressed={selected === change.path}
                        title={change.path}
                        onClick={() => select(change.path)}
                      >
                        <span>{change.path}</span>
                        <small data-status={change.status}>{changeLabels[change.status]}</small>
                      </UiButton>
                    ))}
                  </nav>
                  <div className="checkpoint-code">
                    {currentFileError || currentFile?.binary ? (
                      <Empty
                        className="checkpoint-empty"
                        size="compact"
                        role={currentFileError ? "alert" : "status"}
                        image={currentFileError ? <FileWarning /> : <FileDiff />}
                        title={
                          currentFileError
                            ? translate("无法读取文件差异", "Could not read file difference")
                            : translate("无法显示文本差异", "Unable to display text differences")
                        }
                        description={currentFileError || currentFile?.reason}
                      />
                    ) : currentFile ? (
                      <WorkspaceCode
                        key={selected}
                        path={selected}
                        value={currentFile.after || ""}
                        original={currentFile.before || ""}
                        dark={dark}
                      />
                    ) : (
                      <div className="checkpoint-loading" role="status">
                        <Loader2 size={16} className="spin" aria-hidden="true" />
                        {translate("正在读取文件", "Reading file")}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <Empty
                  className="checkpoint-empty"
                  size="compact"
                  role="status"
                  image={<FileDiff />}
                  title={translate("文件内容没有变化", "File content has not changed")}
                />
              )}
              <CheckpointRestore
                key={`${scope}:${sessionId}:${runId}`}
                sessionId={sessionId}
                runId={runId}
                fingerprint={preflight?.fingerprint}
                ready={ready}
                check={{ onClick: checkFiles, pending: checking, feedback: checkFeedback }}
                onPrepare={() => {
                  setPreflight(undefined);
                }}
              />
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
