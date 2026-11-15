import { Empty } from "@lumo/ui";
import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { useState } from "react";
import { Archive, ArchiveRestore, Loader2, Search, Trash2 } from "lucide-react";
import { useHub } from "../lib/store";
import { sessionBusy } from "../lib/sessions";
import { SessionMore } from "./SessionActions";
import { Select } from "./Select";
import { Modal } from "./Modal";
export function ArchivedSessions() {
  const s = useHub();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const archived = s.sessions
    .filter((t) => t.archivedAt && !t.scheduleId)
    .sort((a, b) => b.archivedAt! - a.archivedAt!);
  const list = archived.filter(
    (t) =>
      (!s.archiveWorkspaceId || t.workspaceId === s.archiveWorkspaceId) &&
      t.name.toLowerCase().includes(query.toLowerCase()),
  );
  const chosen = list.filter((t) => selected.includes(t.id));
  const deletable = chosen.filter((t) => !sessionBusy(t));
  return (
    <section className="archived-sessions">
      <div className="settings-heading">
        <div>
          <h1>归档会话</h1>
          <p>恢复后会重新出现在会话列表中。可按项目筛选并批量管理。</p>
        </div>
      </div>
      <div className="archive-toolbar">
        <label className="archive-search">
          <Search size={16} />
          <UiInput
            aria-label="搜索归档会话"
            placeholder="搜索归档会话"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <Select
          label="筛选归档项目"
          value={s.archiveWorkspaceId || ""}
          options={[
            { value: "", label: "所有项目" },
            ...s.workspaces.map((w) => ({ value: w.id, label: w.name })),
          ]}
          onValueChange={(archiveWorkspaceId) =>
            s.update({ archiveWorkspaceId: archiveWorkspaceId || undefined })
          }
        />
      </div>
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
            disabled={!chosen.length}
            onClick={() => {
              chosen.forEach((t) => s.archiveSession(t.id, false));
              setSelected([]);
            }}
          >
            <ArchiveRestore size={14} />
            恢复所选
          </UiButton>
          <UiButton
            className="secondary danger"
            disabled={!deletable.length}
            onClick={() => setDeleting(true)}
          >
            <Trash2 size={14} />
            删除所选
          </UiButton>
          {chosen.length !== deletable.length && (
            <small>执行中的会话将保留</small>
          )}
        </div>
      )}
      {list.map((t) => (
        <article className="archive-session" key={t.id}>
          <UiInput
            type="checkbox"
            aria-label={`选择归档会话 ${t.name}`}
            checked={selected.includes(t.id)}
            onChange={(e) =>
              setSelected((ids) =>
                e.target.checked
                  ? [...ids, t.id]
                  : ids.filter((id) => id !== t.id),
              )
            }
          />
          <Archive size={18} />
          <div>
            <strong>{t.name}</strong>
            <p>
              {s.workspaces.find((w) => w.id === t.workspaceId)?.name ||
                "未关联项目"}{" "}
              · {new Date(t.archivedAt!).toLocaleDateString("zh-CN")}
              {sessionBusy(t) && " · 任务执行中"}
            </p>
          </div>
          {sessionBusy(t) && (
            <Loader2 size={15} className="spin" aria-label="任务执行中" />
          )}
          <UiButton
            className="secondary"
            onClick={() => s.archiveSession(t.id, false)}
          >
            <ArchiveRestore size={14} />
            恢复
          </UiButton>
          <SessionMore
            session={t}
            project={s.workspaces.find((w) => w.id === t.workspaceId)}
          />
        </article>
      ))}
      {!list.length && (
        <Empty title={query || s.archiveWorkspaceId ? "没有匹配的归档会话" : "暂无归档会话"} description={query || s.archiveWorkspaceId ? "试试调整筛选条件。" : "归档后的会话会保留在这里。"} />
      )}
      {deleting && (
        <Modal title="永久删除所选会话" onClose={() => setDeleting(false)}>
          <p>
            将永久删除所选的 {deletable.length}{" "}
            个已归档会话及其记录，无法撤销。项目文件会保留。
          </p>
          <div className="modal-actions">
            <UiButton className="secondary" onClick={() => setDeleting(false)}>
              取消
            </UiButton>
            <UiButton
              className="primary danger"
              disabled={!deletable.length}
              onClick={() => {
                deletable.forEach((t) => useHub.getState().removeSession(t.id));
                setSelected([]);
                setDeleting(false);
              }}
            >
              永久删除 {deletable.length} 个会话
            </UiButton>
          </div>
        </Modal>
      )}
    </section>
  );
}
