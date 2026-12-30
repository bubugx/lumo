import { t as translate } from "../lib/i18n";
import { useEffect, useState } from "react";
import { Button, MessageFeedback } from "@lumo/ui";
import { call, errorText } from "../lib/bridge";
import { useHub } from "../lib/store";
import {
  isDelimitedSpreadsheet,
  previewKind,
  type CheckpointFilePreview,
} from "../lib/file-preview";
import { registerTaskArtifactPreview, useTaskArtifactPreview } from "../lib/task-artifact-preview";
import { Modal } from "./Modal";
import { PanelLoading } from "./PanelLoading";
import { ArtifactPreview } from "./ArtifactPreview";
import { WorkspaceCode } from "./WorkspaceCode";
import { PagedFilePreview } from "./PagedFilePreview";

/** File and checkpoint inspection shares the original viewers without leaving the task page. */
export function TaskInboxArtifactPreview({ sessionId }: { sessionId?: string }) {
  const request = useTaskArtifactPreview((state) => state.request);
  const session = useHub((state) => state.sessions.find((item) => item.id === sessionId));
  const workspace = useHub((state) =>
    state.workspaces.find((item) => item.id === session?.workspaceId),
  );
  const [content, setContent] = useState("");
  const [original, setOriginal] = useState<string>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [paged, setPaged] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");
  useEffect(() => {
    if (sessionId) return registerTaskArtifactPreview(sessionId);
  }, [sessionId]);
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setDark(document.documentElement.dataset.theme === "dark"),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  const selected = request?.sessionId === sessionId ? request : undefined;
  const cwd = session?.directory || workspace?.path || "";
  const kind = previewKind(selected?.path || "");
  useEffect(() => {
    if (!selected) return;
    let current = true;
    setLoading(true);
    setError("");
    setContent("");
    setOriginal(undefined);
    setPaged(false);
    void (async () => {
      if (selected.diff && selected.runId) {
        const file = await call<CheckpointFilePreview>("task_checkpoint_file", {
          sessionId,
          runId: selected.runId,
          path: selected.path,
        });
        if (file.binary)
          throw Error(
            file.reason ||
              translate(
                "此文件无法显示文本差异，请预览文件。",
                "This document does not show text differences. Please preview the file.",
              ),
          );
        if (current) {
          setContent(file.after || "");
          setOriginal(file.before || "");
        }
        return;
      }
      if (
        ["code", "markdown", "html"].includes(kind) ||
        (selected.diff && isDelimitedSpreadsheet(kind))
      ) {
        const size = await call<number>("read_preview_size", { cwd, path: selected.path });
        if (size > (kind === "html" ? 3.5 : 4) * 1024 * 1024) {
          if (current) setPaged(true);
          return;
        }
        const value = await call<string>("read_preview_file", { cwd, path: selected.path });
        const base = selected.diff
          ? await call<string | null>("git_file_original", { cwd, path: selected.path })
          : undefined;
        if (current) {
          setContent(value);
          setOriginal(base ?? undefined);
        }
      }
    })()
      .catch((failure) => current && setError(errorText(failure)))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [selected, cwd, kind, sessionId]);
  if (!selected) return null;
  return (
    <Modal
      title={selected.path.split(/[\\/]/).at(-1) || translate("任务交付", "Task delivery")}
      className="task-inbox-artifact-modal"
      onClose={() => useTaskArtifactPreview.setState({ request: undefined })}
    >
      {loading ? (
        <PanelLoading label={translate("正在读取任务交付", "Reading task delivery")} />
      ) : error ? (
        <>
          <MessageFeedback>{error}</MessageFeedback>
          {selected.diff && (
            <Button
              className="secondary"
              onClick={() =>
                useTaskArtifactPreview.setState({
                  request: { ...selected, diff: false, runId: undefined },
                })
              }
            >
              {translate("预览当前文件", "Preview current file")}
            </Button>
          )}
        </>
      ) : paged ? (
        <PagedFilePreview cwd={cwd} path={selected.path} key={selected.path} />
      ) : selected.diff || kind === "code" ? (
        <WorkspaceCode path={selected.path} value={content} original={original} dark={dark} />
      ) : (
        <ArtifactPreview
          cwd={cwd}
          path={selected.path}
          content={content}
          imageSessionId={sessionId}
        />
      )}
      <div className="modal-actions">
        <Button
          className="secondary"
          onClick={() => useTaskArtifactPreview.setState({ request: undefined })}
        >
          {translate("返回任务", "Back to task")}
        </Button>
      </div>
    </Modal>
  );
}
