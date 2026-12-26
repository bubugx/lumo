import { getLocale, t as translate } from "../lib/i18n";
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
          <h1>{translate("归档会话", "Archived sessions")}</h1>
          <p>
            {translate(
              "恢复后会重新出现在会话列表中。可按项目筛选并批量管理。",
              "After restoring, they will reappear in the session list. Projects can be filtered and managed in bulk.",
            )}
          </p>
        </div>
      </div>
      <div className="archive-toolbar">
        <ComputerScopePicker section="sessions" />
        <SearchInput
          className="archive-search"
          aria-label={translate("搜索归档会话", "Search archived sessions")}
          placeholder={translate("搜索归档会话", "Search archived sessions")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select
          label={translate("筛选归档项目", "Filter archive items")}
          value={s.archiveWorkspaceId || ""}
          options={[
            { value: "", label: translate("所有项目", "All items") },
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
              aria-label={translate("全选当前归档列表", "Select the current archive list")}
              checked={chosen.length === list.length}
              onChange={(e) =>
                setSelected((ids) =>
                  e.target.checked
                    ? [...new Set([...ids, ...list.map((t) => t.id)])]
                    : ids.filter((id) => !list.some((t) => t.id === id)),
                )
              }
            />
            {translate("全选", "Select all")}
          </label>
          <span>
            {translate("已选 ", "Archived Sessions ")}
            {chosen.length}
            {translate(" 项", " Items")}
          </span>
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
            {translate("恢复所选", "Restore Selected")}
          </UiButton>
          <UiButton
            className="secondary danger"
            disabled={!deletable.length || pending}
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={14} />
            {translate("删除所选", "Delete Selected")}
          </UiButton>
          {chosen.length !== deletable.length && (
            <small>
              {translate("执行中的会话将保留", "The session under implementation will be retained")}
            </small>
          )}
        </div>
      )}
      {list.map((t) => {
        const row = (
          <article className="archive-session" key={t.id}>
            <UiInput
              type="checkbox"
              aria-label={translate("选择归档会话 {0}", "Select Archive Session {0}", t.name)}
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
                {navigation.workspaces.find((w) => w.id === t.workspaceId)?.name ||
                  translate("未关联项目", "Archived Sessions")}{" "}
                · {new Date(t.archivedAt!).toLocaleDateString(getLocale())}
                {t.busy && translate(" · 任务执行中", " :: Ongoing mandate implementation")}
              </p>
            </div>
            {t.busy && (
              <Loader2
                size={15}
                className="spin"
                aria-label={translate("任务执行中", "Task running")}
              />
            )}
            <UiButton
              className="secondary"
              disabled={pending}
              onClick={() => void mutate([t.id], "restore")}
            >
              <ArchiveRestore size={14} />
              {translate("恢复", "Archived Sessions")}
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
          title={
            query || s.archiveWorkspaceId
              ? translate("没有匹配的归档会话", "No archive session matches")
              : translate("暂无归档会话", "No archive session available")
          }
          description={
            query || s.archiveWorkspaceId
              ? translate("试试调整筛选条件。", "ArchivedSessions Try adjusting filter conditions.")
              : translate(
                  "归档后的会话会保留在这里。",
                  "Archived sessions will be retained here.",
                )
          }
        />
      )}
      {deleting && (
        <Modal
          title={translate("永久删除所选会话", "Delete the selected session permanently")}
          onClose={() => setDeleting(false)}
        >
          <p>
            {translate("将永久删除所选的 ", "Deletes selected permanently ")}
            {deletable.length}
            {translate(
              " 个已归档会话及其记录，无法撤销。项目文件会保留。",
              " Can not delete folder: %s: No such folder",
            )}
          </p>
          <div className="modal-actions">
            <UiButton className="secondary" onClick={() => setDeleting(false)}>
              {translate("取消", "Cancel")}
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
              {translate("永久删除 ", "Delete permanently ")}
              {deletable.length}
              {translate(" 个会话", " A session")}
            </UiButton>
          </div>
        </Modal>
      )}
    </section>
  );
}
