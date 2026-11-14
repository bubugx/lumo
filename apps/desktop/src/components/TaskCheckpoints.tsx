import { Button as UiButton } from "@lumo/ui";
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { History, Loader2, RefreshCw, X } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, errorText } from "../lib/bridge";
import { useOverlayScope } from "../lib/overlay-scope";
import { WorkspaceCode } from "./WorkspaceCode";
import { CheckpointRestore } from "./CheckpointRestore";
import { syncHostProjection } from "../lib/store";
import "../checkpoints.css";

interface Checkpoint {
  id: string;
  phase: "before" | "after";
  state: "captured" | "unavailable";
  reason?: string;
  createdAt: number;
  fileCount: number;
  totalBytes: number;
}
interface Change {
  path: string;
  status: "added" | "deleted" | "modified";
}
interface Preview {
  before: Checkpoint;
  after: Checkpoint;
  changes: Change[];
  canRestore: boolean;
  restoreReason: string;
}
interface FilePreview {
  path: string;
  before?: string;
  after?: string;
  binary: boolean;
  reason?: string;
}
interface FilePreflight {
  fingerprint: string;
  fileReady: boolean;
  conversationReady: boolean;
  conversationReason?: string;
  changedFiles: number;
  indexChanged: boolean;
  conflicts: { path?: string; kind: string; reason: string }[];
}

export function TaskCheckpoints({
  sessionId,
  runId,
}: {
  sessionId: string;
  runId: string;
}) {
  const scope = useOverlayScope();
  const [open, setOpen] = useState(false);
  const [generation, refresh] = useState(0);
  const [records, setRecords] = useState<Checkpoint[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [selected, select] = useState("");
  const [file, setFile] = useState<FilePreview>();
  const [loading, setLoading] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [error, setError] = useState("");
  const [preflight, setPreflight] = useState<FilePreflight>();
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [conflictLimit, setConflictLimit] = useState(10);
  const checkEpoch = useRef(0);
  const [dark, setDark] = useState(
    () => document.documentElement.dataset.theme === "dark",
  );
  useEffect(() => {
    if (!open) return;
    const update = () =>
      setDark(document.documentElement.dataset.theme === "dark");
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
    let alive = true;
    setLoading(true);
    setError("");
    setPreview(undefined);
    setRecords([]);
    select("");
    void (async () => {
      const records = await call<Checkpoint[]>("task_checkpoint_list", {
        sessionId,
        runId,
      });
      if (!alive) return;
      setRecords(records);
      if (
        records.some((record) => record.state === "unavailable") ||
        records.length < 2
      )
        return;
      const value = await call<Preview>("task_checkpoint_preview", {
        sessionId,
        runId,
      });
      if (!alive) return;
      setPreview(value);
      select(value.changes[0]?.path || "");
    })()
      .catch((error) => alive && setError(errorText(error)))
      .finally(() => alive && setLoading(false));
    const unlisten = listen<{ sessionId: string; runId: string }>(
      "task-checkpoints-changed",
      (event) => {
        if (
          event.payload.sessionId === sessionId &&
          event.payload.runId === runId
        )
          refresh((value) => value + 1);
      },
    );
    return () => {
      alive = false;
      void unlisten.then((stop) => stop());
    };
  }, [open, generation, sessionId, runId]);
  useEffect(() => {
    let alive = true;
    setFile(undefined);
    if (!open || !selected) {
      setFileLoading(false);
      return;
    }
    setFileLoading(true);
    void call<FilePreview>("task_checkpoint_file", {
      sessionId,
      runId,
      path: selected,
    })
      .then((value) => {
        if (alive) setFile(value);
      })
      .catch((error) => {
        if (alive)
          setFile({ path: selected, binary: true, reason: errorText(error) });
      })
      .finally(() => alive && setFileLoading(false));
    return () => {
      alive = false;
    };
  }, [open, selected, sessionId, runId]);
  if (!desktop) return null;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <UiButton className="copy-response" title="查看本轮执行前后的文件检查点">
          <History size={12} />
          检查点
        </UiButton>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade" />
        <Dialog.Content
          className="modal checkpoint-modal"
          aria-describedby="checkpoint-description"
        >
          <div className="modal-header">
            <Dialog.Title>文件检查点</Dialog.Title>
            <div>
              <UiButton
                className="icon-button"
                disabled={loading}
                aria-label="刷新检查点"
                onClick={() => refresh((value) => value + 1)}
              >
                <RefreshCw size={15} />
              </UiButton>
              <Dialog.Close asChild>
                <UiButton className="icon-button" aria-label="关闭检查点">
                  <X size={17} />
                </UiButton>
              </Dialog.Close>
            </div>
          </div>
          <Dialog.Description
            id="checkpoint-description"
            className="checkpoint-description"
          >
            保存执行前后的工作区原始文件，保留原有暂存和未暂存修改。共享工作区中的其他修改也会出现在快照中。
          </Dialog.Description>
          {loading ? (
            <div className="checkpoint-empty" role="status">
              <Loader2 size={18} className="spin" />
              正在读取检查点
            </div>
          ) : error ? (
            <div className="checkpoint-empty" role="alert">
              {error}
            </div>
          ) : (
            <>
              {records.some((record) => record.state === "unavailable") ? (
                <div className="checkpoint-empty" role="status">
                  {records
                    .filter((record) => record.state === "unavailable")
                    .map((record) => (
                      <p key={record.id}>
                        {record.phase === "before" ? "执行前" : "执行后"}：
                        {record.reason}
                      </p>
                    ))}
                </div>
              ) : records.length < 2 ? (
                <div className="checkpoint-empty" role="status">
                  {records.length
                    ? "执行后检查点尚未完成，请稍后刷新。"
                    : "此任务没有文件检查点，历史任务不会补建。"}
                </div>
              ) : (
                preview && (
                  <>
                    <div className="checkpoint-summary">
                      <span>{preview.changes.length} 个文件变化</span>
                      <span className="checkpoint-counts">
                        执行前 {preview.before.fileCount} 个文件 · 执行后{" "}
                        {preview.after.fileCount} 个文件
                      </span>
                      <UiButton
                        className="checkpoint-check"
                        disabled={checking}
                        onClick={() => void checkFiles()}
                      >
                        {checking ? (
                          <Loader2 size={13} className="spin" />
                        ) : (
                          <RefreshCw size={13} />
                        )}
                        检查恢复条件
                      </UiButton>
                    </div>
                    {(preflight || checkError) && (
                      <div className="checkpoint-preflight" role="status">
                        {preflight && (
                          <p>
                            {preflight.conversationReady
                              ? "原始会话消息边界校验通过。"
                              : preflight.conversationReason ||
                                "会话消息边界尚未验证。"}
                          </p>
                        )}
                        {checkError ? (
                          <p>{checkError}</p>
                        ) : preflight?.fileReady ? (
                          <p>
                            当前变更文件和暂存区未发现冲突。
                            {preflight.indexChanged
                              ? "本轮包含暂存区变更。"
                              : ""}
                          </p>
                        ) : (
                          <>
                            <p>
                              发现 {preflight?.conflicts.length}{" "}
                              处冲突，后续编辑已保留。
                            </p>
                            <ul>
                              {preflight?.conflicts
                                .slice(0, conflictLimit)
                                .map((conflict, index) => (
                                  <li
                                    key={`${conflict.kind}:${conflict.path || ""}:${index}`}
                                  >
                                    {conflict.path && (
                                      <span title={conflict.path}>
                                        {conflict.path}
                                      </span>
                                    )}
                                    {conflict.reason}
                                  </li>
                                ))}
                            </ul>
                            {!!preflight &&
                              preflight.conflicts.length > conflictLimit && (
                                <UiButton
                                  className="checkpoint-check"
                                  onClick={() =>
                                    setConflictLimit((value) => value + 10)
                                  }
                                >
                                  再显示{" "}
                                  {Math.min(
                                    10,
                                    preflight.conflicts.length - conflictLimit,
                                  )}{" "}
                                  处冲突
                                </UiButton>
                              )}
                          </>
                        )}
                      </div>
                    )}
                    <div className="checkpoint-workspace">
                      <nav aria-label="检查点变更文件">
                        {preview.changes.length ? (
                          preview.changes.map((change) => (
                            <UiButton
                              key={change.path}
                              className={
                                selected === change.path ? "active" : ""
                              }
                              aria-pressed={selected === change.path}
                              title={change.path}
                              onClick={() => select(change.path)}
                            >
                              <span>{change.path}</span>
                              <small>
                                {change.status === "added"
                                  ? "新增"
                                  : change.status === "deleted"
                                    ? "删除"
                                    : "修改"}
                              </small>
                            </UiButton>
                          ))
                        ) : (
                          <p>文件内容没有变化</p>
                        )}
                      </nav>
                      <div className="checkpoint-code">
                        {fileLoading ? (
                          <div className="checkpoint-empty" role="status">
                            <Loader2 size={18} className="spin" />
                            正在读取文件
                          </div>
                        ) : file?.binary ? (
                          <div className="checkpoint-empty">{file.reason}</div>
                        ) : file ? (
                          <WorkspaceCode
                            key={selected}
                            path={selected}
                            value={file.after || ""}
                            original={file.before || ""}
                            dark={dark}
                          />
                        ) : (
                          <div className="checkpoint-empty">
                            选择文件查看执行前后的差异
                          </div>
                        )}
                      </div>
                    </div>
                    <CheckpointRestore
                      key={`${scope}:${sessionId}:${runId}`}
                      sessionId={sessionId}
                      runId={runId}
                      fingerprint={preflight?.fingerprint}
                      ready={
                        !!preflight?.fileReady && !!preflight.conversationReady
                      }
                      onPrepare={() => {
                        setPreflight(undefined);
                      }}
                    />
                    <p className="checkpoint-footer">{preview.restoreReason}</p>
                  </>
                )
              )}
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
