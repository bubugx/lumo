import { Button, Input, MessageFeedback } from "@lumo/ui";
import { Check, Download, FolderOpen, Loader2, MessageSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { call, chooseDirectory, desktop, errorText } from "../lib/bridge";
import { syncHostProjection, useHub } from "../lib/store";
import { RefreshButton } from "./RefreshButton";
import { Select } from "./Select";

type Item = {
  id: string;
  title: string;
  cwd: string;
  created: number;
  source: string;
  alreadyImported: boolean;
  hasUpdate: boolean;
};
type Preview = { items: Item[]; warnings: string[] };
type Result = { imported: string[]; skipped: number; errors: string[] };

export function AgentHistoryImport({
  onImported,
  initialAgentId = "",
  onOpenSession,
}: {
  onImported?: () => void;
  initialAgentId?: string;
  onOpenSession?: () => void;
}) {
  const hub = useHub();
  const [agentId, setAgentId] = useState(initialAgentId);
  const [directory, setDirectory] = useState<string>();
  const [workspaceId, setWorkspaceId] = useState("");
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Result>();
  const agents = hub.agents.filter((a) => hub.detections.some((d) => d.id === a.id && d.installed));
  const current = agents.find((a) => a.id === agentId) || agents[0];

  useEffect(() => {
    setPreview(undefined);
    setSelected([]);
    setResult(undefined);
    setError("");
    if (!current || !desktop) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    void call<Preview>("preview_agent_history", { agent: current, directory: directory || null })
      .then((value) => {
        if (alive) setPreview(value);
      })
      .catch((e) => {
        if (alive) setError(errorText(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [current, directory, revision]);

  const term = query.trim().toLowerCase();
  const items =
    preview?.items.filter((item) => `${item.title} ${item.cwd}`.toLowerCase().includes(term)) || [];
  const available = items.filter((item) => !item.alreadyImported);
  const allSelected = available.length > 0 && available.every((item) => selected.includes(item.id));
  const importSelected = async () => {
    if (!current || importing) return;
    setImporting(true);
    setError("");
    try {
      await syncHostProjection();
      const value = await call<Result>("import_agent_history", {
        agent: current,
        directory: directory || null,
        ids: selected,
        workspaceId,
      });
      setResult(value);
      await syncHostProjection();
      setSelected([]);
      setPreview(
        await call<Preview>("preview_agent_history", {
          agent: current,
          directory: directory || null,
        }),
      );
      if (!value.errors.length) onImported?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="agent-import">
      <div className="import-source-row">
        <Select
          label="历史来源 Agent"
          value={current?.id || ""}
          placeholder={hub.detecting ? "检测 Agent 中…" : "未检测到已安装的 Agent"}
          disabled={importing || !desktop || !agents.length}
          options={agents.map((a) => ({ value: a.id, label: a.name }))}
          onValueChange={(id) => {
            setAgentId(id);
            setDirectory(undefined);
          }}
        />
        <Button
          className="secondary"
          disabled={importing || !desktop || !current}
          onClick={() =>
            void chooseDirectory("选择 Agent 的历史会话目录")
              .then((path) => {
                if (path) setDirectory(path);
              })
              .catch((e) => setError(errorText(e)))
          }
        >
          <FolderOpen size={14} />
          选择历史目录
        </Button>
        <RefreshButton
          title="重新扫描历史"
          loading={loading}
          disabled={importing || !desktop || !current}
          onRefresh={() => setRevision((n) => n + 1)}
        />
      </div>
      {directory && (
        <p className="import-source-path" title={directory}>
          {directory}
        </p>
      )}
      {!desktop && <MessageFeedback>请在桌面应用中导入本机历史会话。</MessageFeedback>}
      {desktop && !current && !hub.detecting && (
        <MessageFeedback>未检测到已安装的 Agent，请先在“Agents”中安装或重新检测。</MessageFeedback>
      )}
      <div className="import-source-row">
        <Input
          aria-label="搜索历史会话"
          placeholder="搜索会话或项目…"
          value={query}
          disabled={!current}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select
          label="导入到项目"
          value={workspaceId}
          disabled={importing || !current}
          options={[
            { value: "", label: "自动关联原项目", description: "按历史会话的原目录匹配已有项目" },
            ...hub.workspaces.map((w) => ({
              value: w.id,
              label: `导入到项目：${w.name}`,
              description: w.path,
            })),
          ]}
          onValueChange={setWorkspaceId}
        />
      </div>
      <p className="import-project-help">
        {workspaceId
          ? "历史会话将归入所选项目，继续任务时使用该项目目录。"
          : "按原项目目录匹配已有项目；未匹配的会话保留原目录。"}
      </p>
      {loading && (
        <div className="import-empty" role="status">
          <Loader2 className="spin" size={22} />
          <span>读取历史会话…</span>
        </div>
      )}
      {preview && !loading && (
        <>
          <div className="import-selection-bar">
            <span>
              共 {preview.items.length} 个会话 · 已选 {selected.length} 个
            </span>
            {!!available.length && (
              <Button
                className="text-button"
                disabled={importing}
                onClick={() => {
                  setSelected(
                    allSelected
                      ? selected.filter((id) => !available.some((item) => item.id === id))
                      : [...new Set([...selected, ...available.map((item) => item.id)])].slice(
                          0,
                          100,
                        ),
                  );
                }}
              >
                {allSelected ? "取消选择" : "选择前 100 个未导入会话"}
              </Button>
            )}
          </div>
          <div className="import-items" aria-label="历史会话列表">
            <section className="import-group">
              {!items.length && (
                <p className="import-group-empty">
                  {preview.items.length
                    ? "没有匹配的历史会话"
                    : "未发现历史会话，可手动选择历史目录。"}
                </p>
              )}
              {items.map((item) => (
                <label
                  className={`import-item ${item.alreadyImported ? "imported" : ""}`}
                  key={item.id}
                  title={item.source}
                >
                  <Input
                    type="checkbox"
                    aria-label={`选择会话：${item.title}`}
                    checked={item.alreadyImported || selected.includes(item.id)}
                    disabled={
                      importing ||
                      item.alreadyImported ||
                      (selected.length >= 100 && !selected.includes(item.id))
                    }
                    onChange={(event) =>
                      setSelected((ids) =>
                        event.target.checked
                          ? [...ids, item.id]
                          : ids.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span>
                    <strong>{item.title}</strong>
                    <small>
                      {[
                        item.cwd || "未记录项目路径",
                        item.created ? new Date(item.created).toLocaleString() : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                  {item.alreadyImported ? (
                    <small className="import-tag">
                      <Check size={11} />
                      已导入
                    </small>
                  ) : item.hasUpdate ? (
                    <small className="import-tag">有更新 · 导入新副本</small>
                  ) : (
                    <MessageSquare size={14} />
                  )}
                </label>
              ))}
            </section>
          </div>
          {!!preview.warnings.length && (
            <div className="import-notices">
              {preview.warnings.map((text, i) => (
                <p key={i}>{text}</p>
              ))}
            </div>
          )}
        </>
      )}
      {error && <MessageFeedback>{error}</MessageFeedback>}
      {result && (
        <div role="status" className="import-result">
          <p>
            <Check size={14} />
            已导入 {result.imported.length} 个会话
            {result.skipped ? `，略过 ${result.skipped} 个已有会话` : ""}
          </p>
          {result.errors.map((text, i) => (
            <MessageFeedback key={i}>{text}</MessageFeedback>
          ))}
          {!!result.imported.length && (
            <Button
              className="secondary"
              onClick={() => {
                const id = result.imported[0];
                const session = useHub.getState().sessions.find((s) => s.id === id);
                if (session) {
                  useHub.getState().update({
                    activeSession: id,
                    activeWorkspace: session.workspaceId,
                    page: "workbench",
                  });
                  onOpenSession?.();
                }
              }}
            >
              打开导入会话
            </Button>
          )}
        </div>
      )}
      <div className="import-footer">
        <small>导入为独立会话，可在工作台继续任务；来源有更新时保留已有会话并导入新副本。</small>
        <Button
          className="primary"
          loading={importing}
          disabled={!current || !selected.length || importing || loading}
          onClick={() => void importSelected()}
        >
          <Download size={14} />
          导入{selected.length ? ` ${selected.length} 个会话` : "历史会话"}
        </Button>
      </div>
    </div>
  );
}
