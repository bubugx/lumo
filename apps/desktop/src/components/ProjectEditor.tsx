import { t as translate } from "../lib/i18n";
import { renameProject, saveProject } from "../lib/project-persistence";
import { useRef, useState } from "react";
import { Button, Input } from "@lumo/ui";
import { FolderPlus, FolderClosed, Loader2, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Modal } from "./Modal";
import { useProjectEditor, closeProjectEditor } from "../lib/project-editor";
import { projectRoots } from "../lib/projects";
import { useHub } from "../lib/store";
import { call, desktop, errorText, uid } from "../lib/bridge";
import { useComposerDropZone } from "../lib/use-composer-drop-zone";
import type { ProjectRoot } from "@lumo/protocol/projects";
import "./ProjectEditor.less";

export function ProjectEditor() {
  const request = useProjectEditor((state) => state.request);
  if (request?.renameOnly && request.id)
    return <RenameProject key={request.id} projectId={request.id} />;
  return request ? (
    <Editor
      key={request.id || "new"}
      projectId={request.id}
      suggestedName={request.suggestedName}
      requireDirectory={request.requireDirectory}
    />
  ) : null;
}

function RenameProject({ projectId }: { projectId: string }) {
  const original = useRef(useHub.getState().workspaces.find(({ id }) => id === projectId)).current;
  const [name, setName] = useState(original?.name || "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const canSave = !!original && !!name.trim();
  return (
    <Modal
      title={translate("重命名项目", "Rename Item")}
      className="project-editor"
      onClose={() => {
        if (!pending) closeProjectEditor();
      }}
    >
      <form
        aria-busy={pending}
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending || !canSave) return;
          setPending(true);
          setError("");
          try {
            closeProjectEditor(await renameProject(projectId, name, original.revision || 0));
          } catch (reason) {
            setError(errorText(reason));
            setPending(false);
          }
        }}
      >
        <label className="project-editor-name">
          <span>{translate("项目名称", "Title of project")}</span>
          <Input
            autoFocus
            maxLength={120}
            value={name}
            disabled={pending}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="project-editor-error">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <Button
            type="button"
            className="secondary"
            disabled={pending}
            onClick={() => closeProjectEditor()}
          >
            {translate("取消", "Cancel")}
          </Button>
          <Button
            type="submit"
            className="primary"
            disabled={pending || !canSave}
            loading={pending}
          >
            {translate("保存修改", "Save Changes")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Editor({
  projectId,
  suggestedName,
  requireDirectory,
}: {
  projectId?: string;
  suggestedName?: string;
  requireDirectory?: boolean;
}) {
  const original = useRef(
    useHub.getState().workspaces.find((project) => project.id === projectId),
  ).current;
  const [name, setName] = useState(original?.name || suggestedName || "");
  const [roots, setRoots] = useState<ProjectRoot[]>(original ? projectRoots(original) : []);
  const [pending, setPending] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState("");
  const dropArea = useRef<HTMLDivElement>(null);
  const importing = useRef(false);
  const busy = pending || choosing;
  const canSave =
    roots.length <= 10 && (requireDirectory ? roots.length > 0 : !!name.trim() || roots.length > 0);
  const addDirectories = async (files?: (File | string)[]) => {
    if (busy || importing.current) return;
    importing.current = true;
    setChoosing(true);
    setError("");
    try {
      const selected =
        files ??
        (await open({
          title: translate("选择关联目录", "ProjectEditor choose associated directory"),
          directory: true,
          multiple: true,
        }));
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      const added: ProjectRoot[] = [];
      for (const file of paths) {
        const path = typeof file === "string" ? file : (file as File & { path?: string }).path;
        if (!path)
          throw Error(
            translate(
              "无法读取本机路径，请从文件管理器拖入，或点击“添加目录”重新选择",
              "Could not read the local path. Drag it from your file manager or choose Add folder.",
            ),
          );
        const target = await call<{ path: string; name: string; filePath?: string }>(
          "workspace_target",
          { path },
        );
        added.push({
          ...target,
          id: uid(),
          name: target.path.split(/[\\/]/).pop() || target.name || target.path,
        });
      }
      const next = [
        ...roots,
        ...added.filter(
          (root, index) =>
            !roots.some((old) => old.path === root.path) &&
            added.findIndex((old) => old.path === root.path) === index,
        ),
      ];
      if (next.length > 10)
        throw Error(
          translate(
            "一个项目最多关联 10 个目录，请减少后重新添加",
            "A project can have up to 10 associated directories; reduce and re-add them if necessary.",
          ),
        );
      setRoots(next);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      importing.current = false;
      setChoosing(false);
    }
  };
  const { dragging, ...dropHandlers } = useComposerDropZone(dropArea, {
    onFiles: (files) => void addDirectories(files),
    onError: setError,
    enabled: desktop && !busy && roots.length < 10,
  });
  return (
    <Modal
      title={original ? translate("编辑项目", "Edit Item") : translate("创建项目", "Create Item")}
      className="project-editor"
      onClose={() => {
        if (!busy) closeProjectEditor();
      }}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || importing.current || !canSave) return;
          setPending(true);
          setError("");
          try {
            const saved = await saveProject({
              id: projectId,
              name,
              roots,
              expectedRevision: original?.revision || 0,
            });
            closeProjectEditor(saved);
            void useHub.getState().scan();
          } catch (reason) {
            setError(errorText(reason));
          } finally {
            setPending(false);
          }
        }}
      >
        <label className="project-editor-name">
          <span>{translate("项目名称", "Title of project")}</span>
          <Input
            autoFocus
            aria-label={translate("项目名称", "Title of project")}
            value={name}
            maxLength={120}
            disabled={busy}
            placeholder={
              roots.length
                ? translate("留空使用「{0}」", "ProjectEditor leave blank with \"{0}\"", roots[0].name)
                : translate(
                    "例如：商城、产品规划、日常研究",
                    "For example: shopping malls, product planning, daily research",
                  )
            }
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className="project-editor-heading">
          <span>
            {translate("关联目录", "Association Directory ")}{" "}
            <small>
              {requireDirectory ? translate("必填", "ProjectEditor required") : translate("可选", "ProjectEditor optional")} ·{" "}
              {roots.length} / 10
            </small>
          </span>
          <Button
            type="button"
            className="text-button"
            disabled={busy || !desktop || roots.length >= 10}
            onClick={() => void addDirectories()}
          >
            <FolderPlus size={15} />
            {translate("添加目录", "Add Directory")}
          </Button>
        </div>
        <div
          ref={dropArea}
          className="project-editor-drop"
          role="region"
          aria-label={translate(
            "关联目录，可拖入文件或文件夹",
            "Drop a file or folder to link its directory.",
          )}
          aria-busy={choosing}
          data-dragging={dragging || undefined}
          {...dropHandlers}
        >
          {roots.length ? (
            <ul className="project-editor-roots">
              {roots.map((root) => (
                <li key={root.id}>
                  <FolderClosed size={17} />
                  <span>
                    <strong>{root.name}</strong>
                    <small className="project-editor-path" title={root.path}>
                      {root.path}
                    </small>
                  </span>
                  <Button
                    type="button"
                    className="icon-button"
                    aria-label={translate(
                      "移除关联目录：{0}",
                      "ProjectEditor removing associated directory: {0}",
                      root.name,
                    )}
                    disabled={busy}
                    onClick={() => setRoots(roots.filter((entry) => entry.id !== root.id))}
                  >
                    <X size={15} />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="project-editor-empty">
              {choosing ? <Loader2 size={22} className="spin" /> : <FolderClosed size={22} />}
              <span>
                {choosing
                  ? translate("正在添加目录…", "ProjectEditor adding directory…")
                  : desktop
                    ? translate("拖入文件或文件夹", "ProjectEditor drag files or folders")
                    : translate(
                        "先用项目整理会话和任务",
                        "ProjectEditor first organize sessions and tasks with project",
                      )}
              </span>
            </div>
          )}
          {dragging && (
            <div className="project-editor-drop-hint">
              {translate("松开以添加关联目录", "ProjectEditor release to add associated directory")}
            </div>
          )}
        </div>
        {original && (
          <p className="project-editor-hint">
            {translate(
              "移除关联只调整后续执行范围，文件和历史会话会保留。正在执行和排队的任务继续使用原现场。",
              "Remove associations and only adjust subsequent execution scope. Files and historical sessions will be retained. Tasks in progress and in queue will continue to use the original context.",
            )}
          </p>
        )}
        {error && (
          <p role="alert" className="project-editor-error">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <Button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => closeProjectEditor()}
          >
            {translate("取消", "Cancel")}
          </Button>
          <Button type="submit" className="primary" disabled={busy || !canSave} loading={pending}>
            {original
              ? translate("保存修改", "Save Changes")
              : translate("创建项目", "Create Item")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
