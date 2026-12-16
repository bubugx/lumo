import { Empty, SearchInput } from "@lumo/ui";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useMemo, useState } from "react";
import { Archive, ArchiveRestore, Loader2, Trash2 } from "lucide-react";
import { useHub } from "../lib/store";
import { createNavigationSelector } from "../lib/navigation-sessions";
import {
  computerNavigation,
  manageComputerSession,
  useComputerWorkspace,
} from "../lib/computer-workspace";
import { computerReference } from "../lib/computer-identity";
import { ComputerIndexStatus, ComputerScopePicker } from "./ComputerScopePicker";
import { ComputerSessionContext } from "./ComputerSessionContext";
import { MessageFeedback } from "@lumo/ui";
import { errorText } from "../lib/bridge";
import { SessionMore } from "./SessionActions";
import { Select } from "./Select";
import { Modal } from "./Modal";
const localNavigation = createNavigationSelector();
export function ArchivedSessions() {
  const s = useHub();
  const computers = useComputerWorkspace();
  const localSessions = useHub(localNavigation);
  const navigation = useMemo(
    () => computerNavigation(computers.scopes.sessions, localSessions, s.workspaces, computers),
    [computers, localSessions, s.workspaces],
  );
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const mutate = async (ids: string[], action: "restore" | "delete") => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      for (const id of ids) {
        if (computerReference(id)) await manageComputerSession(id, action);
        else if (action === "restore") s.archiveSession(id, false);
        else s.removeSession(id);
      }
      setSelected([]);
      setDeleting(false);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setPending(false);
    }
  };
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const archived = navigation.sessions
    .filter((t) => t.archivedAt && !t.scheduleId)
    .sort((a, b) => b.archivedAt! - a.archivedAt!);
  const list = archived.filter(
    (t) =>
      (!s.archiveWorkspaceId || t.workspaceId === s.archiveWorkspaceId) &&
      t.name.toLowerCase().includes(query.toLowerCase()),
  );
  const chosen = list.filter((t) => selected.includes(t.id));
  const deletable = chosen.filter((t) => !t.busy);
  return (
    <section className="archived-sessions">
      <div className="settings-heading">
        <div>
          <h1>归档会话</h1>
          <p>恢复后会重新出现在会话列表中。可按项目筛选并批量管理。</p>
        </div>
      </div>
      <div className="archive-toolbar">
        <ComputerScopePicker section="sessions" />
        <SearchInput
          className="archive-search"
          aria-label="搜索归档会话"
          placeholder="搜索归档会话"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select
          label="筛选归档项目"
          value={s.archiveWorkspaceId || ""}
          options={[
            { value: "", label: "所有项目" },
            ...navigation.workspaces.map((w) => ({ value: w.id, label: w.name })),
          ]}
          onValueChange={(archiveWorkspaceId) =>
            s.update({ archiveWorkspaceId: archiveWorkspaceId || undefined })
          }
        />
      </div>
      <ComputerIndexStatus />
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {!!list.length && (
        <div className="archive-batch">
          <label>
            <UiInput
              type="checkbox"
              aria-label="全选当前归档列表"
              checked={chosen.length === list.length}
              onChange={(e) =>
                setSelected((ids) =>
                  e.target.checked
                    ? [...new Set([...ids, ...list.map((t) => t.id)])]
                    : ids.filter((id) => !list.some((t) => t.id === id)),
                )
              }
            />
            全选
          </label>
          <span>已选 {chosen.length} 项</span>
          <UiButton
            className="secondary"
            disabled={!chosen.length || pending}
            onClick={() =>
              void mutate(
                chosen.map((item) => item.id),
                "restore",
              )
            }
          >
            <ArchiveRestore size={14} />
            恢复所选
          </UiButton>
          <UiButton
            className="secondary danger"
            disabled={!deletable.length || pending}
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={14} />
            删除所选
          </UiButton>
          {chosen.length !== deletable.length && <small>执行中的会话将保留</small>}
        </div>
      )}
      {list.map((t) => {
        const row = (
          <article className="archive-session" key={t.id}>
            <UiInput
              type="checkbox"
              aria-label={`选择归档会话 ${t.name}`}
              checked={selected.includes(t.id)}
              onChange={(e) =>
                setSelected((ids) =>
                  e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id),
                )
              }
            />
            <Archive size={18} />
            <div>
              <strong>{t.name}</strong>
              <p>
                {navigation.workspaces.find((w) => w.id === t.workspaceId)?.name || "未关联项目"} ·{" "}
                {new Date(t.archivedAt!).toLocaleDateString("zh-CN")}
                {t.busy && " · 任务执行中"}
              </p>
            </div>
            {t.busy && <Loader2 size={15} className="spin" aria-label="任务执行中" />}
            <UiButton
              className="secondary"
              disabled={pending}
              onClick={() => void mutate([t.id], "restore")}
            >
              <ArchiveRestore size={14} />
              恢复
            </UiButton>
            {!computerReference(t.id) && (
              <SessionMore
                session={t}
                project={navigation.workspaces.find((w) => w.id === t.workspaceId)}
              />
            )}
          </article>
        );
        return computerReference(t.id) ? (
          <ComputerSessionContext key={t.id} session={t}>
            {row}
          </ComputerSessionContext>
        ) : (
          row
        );
      })}
      {!list.length && (
        <Empty
          title={query || s.archiveWorkspaceId ? "没有匹配的归档会话" : "暂无归档会话"}
          description={
            query || s.archiveWorkspaceId ? "试试调整筛选条件。" : "归档后的会话会保留在这里。"
          }
        />
      )}
      {deleting && (
        <Modal title="永久删除所选会话" onClose={() => setDeleting(false)}>
          <p>
            将永久删除所选的 {deletable.length} 个已归档会话及其记录，无法撤销。项目文件会保留。
          </p>
          <div className="modal-actions">
            <UiButton className="secondary" onClick={() => setDeleting(false)}>
              取消
            </UiButton>
            <UiButton
              className="primary danger"
              disabled={!deletable.length || pending}
              loading={pending}
              onClick={() =>
                void mutate(
                  deletable.map((item) => item.id),
                  "delete",
                )
              }
            >
              永久删除 {deletable.length} 个会话
            </UiButton>
          </div>
        </Modal>
      )}
    </section>
  );
}
