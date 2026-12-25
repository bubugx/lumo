import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button, Empty, Input, MessageFeedback, Textarea } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { Modal } from "@lumo/web-shared";
import { ArrowUpRight, Plus } from "lucide-react";
import { AdminPagination, useListPagination } from "./AdminPagination";
import { LoadingState } from "./LoadingState";

const kinds = { sponsor: "赞助商", supporter: "赞助者" };
type Entry = {
  id?: number;
  kind: keyof typeof kinds;
  name: string;
  description: string;
  url: string;
  imageUrl: string;
  position: number;
  enabled: boolean;
};
const defaultEntry: Entry = {
  kind: "sponsor",
  name: "",
  description: "",
  url: "",
  imageUrl: "",
  position: 10,
  enabled: false,
};
const path = "/v1/admin/sponsors";
const SponsorAnalytics = lazy(() => import("./SponsorAnalytics"));

type SponsorManagementProps = {
  request: (path: string, options?: RequestInit) => Promise<any>;
  revision: number;
};

export function Sponsors(props: SponsorManagementProps) {
  const [view, setView] = useState<"directory" | "analytics">("directory");
  return (
    <>
      <div className="status-tabs" role="group" aria-label="赞助管理视图">
        <Button aria-pressed={view === "directory"} onClick={() => setView("directory")}>
          官网名单
        </Button>
        <Button aria-pressed={view === "analytics"} onClick={() => setView("analytics")}>
          点击统计
        </Button>
      </div>
      {view === "directory" ? (
        <SponsorDirectory {...props} />
      ) : (
        <Suspense fallback={<LoadingState label="正在加载赞助统计图表…" />}>
          <SponsorAnalytics {...props} />
        </Suspense>
      )}
    </>
  );
}

function SponsorDirectory({ request, revision }: SponsorManagementProps) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [filter, setFilter] = useState<"all" | Entry["kind"]>("all");
  const [dialog, setDialog] = useState<{ entry: Entry; remove?: boolean }>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const requester = useRef(request);
  requester.current = request;
  const { items, pagination } = useListPagination(
    entries.filter((entry) => filter === "all" || filter === entry.kind),
    filter,
  );
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    requester
      .current(path)
      .then(({ entries: result }) => {
        if (active) setEntries(result);
      })
      .catch((error: Error) => {
        if (active) setLoadError(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [revision]);

  function open(entry: Entry, remove = false) {
    setFormError("");
    setDialog({ entry, remove });
  }
  async function save() {
    const { entry, remove } = dialog;
    setBusy(true);
    setFormError("");
    try {
      const result = await request(path, {
        method: "POST",
        body: JSON.stringify(remove ? { id: entry.id, remove: true } : entry),
      });
      setEntries(result.entries);
      setNotice(`${remove ? "已删除" : "已保存"} ${entry.name.trim()}`);
      setDialog(undefined);
    } catch (error) {
      setFormError(error.message);
    } finally {
      setBusy(false);
    }
  }
  function patch(fields: Partial<Entry>) {
    setDialog({ ...dialog, entry: { ...dialog.entry, ...fields } });
  }
  const draft = dialog?.entry;
  return (
    <section className="card" aria-busy={loading}>
      <div className="recommendation-bar">
        <h2>官网赞助名单</h2>
        <Button
          className="button primary"
          disabled={loading || busy}
          onClick={() => open({ ...defaultEntry, kind: filter === "all" ? "sponsor" : filter })}
        >
          <Plus size={15} /> 新增条目
        </Button>
      </div>
      <p className="muted sponsor-admin-note">
        启用的条目按排序值从小到大显示在官网赞助页。赞助者名单为空时，官网隐藏该区。
      </p>
      <div className="status-tabs" role="group" aria-label="赞助名单分类">
        {(["all", "sponsor", "supporter"] as const).map((kind) => (
          <Button key={kind} aria-pressed={kind === filter} onClick={() => setFilter(kind)}>
            {kind === "all" ? "全部" : kinds[kind]}
          </Button>
        ))}
      </div>
      {loadError && <MessageFeedback>{loadError}</MessageFeedback>}
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
      {items.length > 0 ? (
        <div className="table-scroll">
          <table className="recommendation-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>分类</th>
                <th>排序</th>
                <th>官网展示</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((entry) => (
                <tr key={entry.id}>
                  <td className="recommendation-copy">
                    {entry.url ? (
                      <a href={entry.url} target="_blank" rel="noreferrer">
                        <strong>{entry.name}</strong> <ArrowUpRight size={12} />
                      </a>
                    ) : (
                      <strong>{entry.name}</strong>
                    )}
                    {entry.description && <div className="muted">{entry.description}</div>}
                  </td>
                  <td data-label="分类">{kinds[entry.kind]}</td>
                  <td data-label="排序">{entry.position}</td>
                  <td data-label="官网展示">
                    <span className={`release-status ${entry.enabled ? "published" : "withdrawn"}`}>
                      {entry.enabled ? "已启用" : "已停用"}
                    </span>
                  </td>
                  <td>
                    <div className="recommendation-actions">
                      <Button
                        className="button"
                        disabled={loading || busy}
                        onClick={() => open(entry)}
                      >
                        编辑
                      </Button>
                      <Button
                        className="button"
                        disabled={loading || busy}
                        onClick={() => open(entry, true)}
                      >
                        删除
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : loading ? (
        <LoadingState label="正在读取赞助名单…" />
      ) : (
        !loadError && <Empty title="该分类暂无条目" size="compact" />
      )}
      <AdminPagination {...pagination} disabled={loading || busy} label="赞助名单分页" />
      {draft && (
        <Modal
          title={dialog.remove ? "删除赞助条目" : draft.id ? "编辑赞助条目" : "新增赞助条目"}
          busy={busy}
          onClose={() => setDialog(undefined)}
        >
          <form
            className="recommendation-form"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {dialog.remove ? (
              <p>确定从官网赞助名单删除「{draft.name}」？</p>
            ) : (
              <>
                <label>
                  分类
                  <Select
                    label="赞助分类"
                    value={draft.kind}
                    onValueChange={(kind) => patch({ kind: kind as Entry["kind"] })}
                    options={Object.entries(kinds).map(([value, label]) => ({ value, label }))}
                  />
                </label>
                <label>
                  名称
                  <Input
                    required
                    maxLength={60}
                    value={draft.name}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                </label>
                <label>
                  说明（选填）
                  <Textarea
                    rows={3}
                    maxLength={240}
                    value={draft.description}
                    onChange={(e) => patch({ description: e.target.value })}
                  />
                </label>
                <label>
                  网站链接（选填）
                  <Input
                    type="url"
                    maxLength={2048}
                    placeholder="https://"
                    value={draft.url}
                    onChange={(e) => patch({ url: e.target.value })}
                  />
                </label>
                <label>
                  标志或头像地址（选填）
                  <Input
                    type="url"
                    maxLength={2048}
                    placeholder="https://"
                    value={draft.imageUrl}
                    onChange={(e) => patch({ imageUrl: e.target.value })}
                  />
                </label>
                <label>
                  排序
                  <Input
                    type="number"
                    min={0}
                    max={99999}
                    required
                    value={Number.isNaN(draft.position) ? "" : draft.position}
                    onChange={(e) => patch({ position: e.target.valueAsNumber })}
                  />
                </label>
                <label>
                  <Input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => patch({ enabled: e.target.checked })}
                  />{" "}
                  在官网展示
                </label>
              </>
            )}
            {formError && <MessageFeedback>{formError}</MessageFeedback>}
            <footer className="dialog-actions">
              <Button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => setDialog(undefined)}
              >
                取消
              </Button>
              <Button className="button primary" type="submit" loading={busy}>
                {dialog.remove ? "确认删除" : "保存"}
              </Button>
            </footer>
          </form>
        </Modal>
      )}
    </section>
  );
}
