import { Button, Empty, SearchInput, confirmAction, message } from "@lumo/ui";
import { ArrowUpRight, HardDrive, Loader2, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, errorText } from "../lib/bridge";
import { leaveComputerSession } from "../lib/computer-workspace";
import type { SettingsTab } from "../lib/settings-navigation";
import { useHub } from "../lib/store";
import { taskInbox } from "../lib/task-inbox";
import { RefreshButton } from "./RefreshButton";
import "./StorageSettings.less";

const categories = {
  sessions: ["会话与文件", "#6557a7"],
  workspaces: ["任务工作区", "#2e8588"],
  database: ["数据库", "#567bb3"],
  agents: ["Agent 状态", "#b17635"],
  instances: ["其他 Lumo 实例", "#8b7865"],
  components: ["插件与运行组件", "#8b669b"],
  backups: ["备份", "#627997"],
  maintenance: ["日志与应用缓存", "#758d57"],
  projectFiles: ["项目内的会话文件", "#6996ab"],
  webCache: ["WebKit 磁盘缓存", "#ad634d"],
  systemCache: ["系统应用缓存", "#a1815e"],
  systemData: ["系统应用数据", "#6e7889"],
  scratch: ["临时执行文件", "#a38742"],
  other: ["其他应用数据", "#8b8b93"],
} as const;
const fields = {
  snapshot: "会话记录",
  events: "数据库事件",
  payloads: "消息正文",
  attachments: "附件",
  artifacts: "产物",
  workspace: "任务工作区",
  agent: "Agent 历史",
  diagnostics: "执行追踪",
  shared: "共享文件",
} as const;
type Field = keyof typeof fields;
type Session = { id: string; name: string; archived: boolean; updatedAt: number } & Record<
  Field,
  number
>;
type Task = {
  id: string;
  name: string;
  sessionId?: string;
  updatedAt: number;
  workspace: number;
  record: number;
  releasable: boolean;
};
const directoryActions = {
  scratch: ["清理临时文件", "清除闲置会话和已退出客户端留下的临时文件。仍在使用的目录会保留。"],
  logs: ["清理诊断日志", "清除本机客户端的诊断日志。"],
  traces: ["清理执行追踪", "清除已结束的执行追踪日志。"],
  cache: ["清理应用缓存", "清除可重建的本机应用缓存。"],
  agentCache: ["清理 Agent 缓存", "按保留规则清除过期的 Agent Shell 快照。"],
  speech: ["清理语音缓存", "清除语音识别的辅助文件，下次使用时重新生成。"],
  backups: ["删除备份", "永久删除此目录下的备份，届时将无法使用这些副本恢复。"],
  storageBackups: ["删除迁移备份", "永久删除旧存储的迁移备份，届时将无法使用这些副本恢复。"],
  resourceTrash: ["清空资源回收目录", "永久删除资源回收目录中的文件。"],
} as const;
type Group = {
  kind: keyof typeof categories;
  path: string;
  bytes: number;
  cleanup?: keyof typeof directoryActions;
};
type Inventory = {
  groups: Group[];
  sessions: Session[];
  tasks: Task[];
  database?: { unusedBytes: number; walBytes: number };
  scannedAt: number;
  skipped: number;
  warnings: string[];
  diskCacheCleanup: boolean;
  payloadAudit?: {
    currentFiles: number;
    backupFiles: number;
    backupBytes: number;
    unclassifiedFiles: number;
    unclassifiedBytes: number;
  };
};
type Report = {
  removedFiles: number;
  reclaimedBytes: number;
  walReclaimedBytes: number;
  inUse?: number;
  errors: string[];
};

function size(bytes: number) {
  const power = bytes ? Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024))) : 0;
  return (
    new Intl.NumberFormat("zh-CN", { maximumFractionDigits: power > 1 ? 2 : 0 }).format(
      bytes / 1024 ** power,
    ) +
    " " +
    ["B", "KiB", "MiB", "GiB", "TiB"][power]
  );
}

function openSession(id: string) {
  const hub = useHub.getState();
  const session = hub.sessions.find((entry) => entry.id === id);
  if (!session) {
    hub.notify("会话已移除，请刷新存储统计");
    return;
  }
  leaveComputerSession();
  hub.update({ activeSession: id, activeWorkspace: session.workspaceId, page: "workbench" });
}

export default function StorageSettings() {
  const [data, setData] = useState<Inventory>();
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"locations" | "sessions" | "tasks">("locations");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(25);
  const pending = useRef(false);
  const inventoryScan = useRef<Promise<void> | undefined>(undefined);

  function refresh(includeBackupReferences = false) {
    const previous = inventoryScan.current;
    const scan = (previous?.catch(() => {}) || Promise.resolve())
      .then(() => call<Inventory>("storage_inventory", { includeBackupReferences }))
      .then(setData)
      .finally(() => {
        if (inventoryScan.current === scan) inventoryScan.current = undefined;
      });
    inventoryScan.current = scan;
    return scan;
  }

  async function run(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      message(errorText(error), "error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    void run(refresh);
  }, []);

  function cleanup(title: string, description: string, action: () => Promise<string | undefined>) {
    void run(async () => {
      if (!(await confirmAction(description, { title, confirmText: title }))) return;
      try {
        const result = await action();
        if (result) message(result, "success");
      } finally {
        void refresh().catch((error) => {
          message("刷新统计失败。 " + errorText(error), "error");
        });
      }
    });
  }

  function compactDatabase() {
    cleanup("整理数据库", "回收 SQLite 空闲页与写入日志空间。请在任务空闲时整理。", async () => {
      const report = await call<{ reclaimedBytes: number; walPending: boolean }>(
        "compact_storage_database",
      );
      return (
        "数据库已整理，回收 " +
        size(report.reclaimedBytes) +
        (report.walPending ? "。写入日志当前仍在使用，可稍后重试。" : "。")
      );
    });
  }

  function clearWebCache() {
    cleanup(
      "清理网页缓存",
      "清除 WebKit 网页磁盘缓存，保留登录状态与网站数据。下次打开网页时会重新下载缓存。",
      async () => {
        await call("clear_storage_web_cache");
        return "WebKit 已完成网页磁盘缓存清理。";
      },
    );
  }

  function clearDirectory(group: Group) {
    const target = group.cleanup;
    if (!target) return;
    const [title, description] = directoryActions[target];
    cleanup(title, description + "\n\n" + group.path, async () => {
      const result = await call<Report>("clear_storage_directory", { target });
      if (result.errors.length)
        message("部分文件清理失败", "error", { details: result.errors.join("\n") });
      const kept = result.inUse ? "仍在使用的文件已保留。" : "";
      if (!result.removedFiles) {
        if (kept || !result.errors.length)
          message(kept || "当前没有可清理的文件。", kept ? "warning" : "info");
        return;
      }
      return `已清理 ${result.removedFiles} 个文件，回收约 ${size(result.reclaimedBytes)}。${kept}`;
    });
  }

  function settings(tab: SettingsTab) {
    useHub.getState().update({ page: "settings", settingsTarget: { tab } });
  }

  function directoryAction(group: Group): { label: string; run: () => void } | undefined {
    const name = group.path.split(/[/\\]/).at(-1);
    if (group.cleanup)
      return {
        label: directoryActions[group.cleanup][0],
        run: () => clearDirectory(group),
      };
    if (group.kind === "webCache" && data?.diskCacheCleanup)
      return { label: "清理网页缓存", run: clearWebCache };
    if (name === "host-runtime" && data?.database)
      return { label: "整理数据库", run: compactDatabase };
    if (group.kind === "sessions" || group.kind === "projectFiles")
      return { label: "查看会话", run: () => switchView("sessions") };
    if (group.kind === "workspaces") return { label: "查看任务", run: () => switchView("tasks") };
    switch (name) {
      case "skills":
        return { label: "管理 Skills", run: () => settings("skill") };
      case "rules":
        return { label: "管理规则", run: () => settings("rule") };
      case "mcp":
        return { label: "管理 MCP", run: () => settings("mcp") };
      case "knowledge":
        return { label: "管理知识库", run: () => settings("knowledge") };
      case "plugins":
        return { label: "管理插件", run: () => settings("plugins") };
      case "cli":
        return { label: "管理 Agents", run: () => settings("agents") };
      case "memory":
        return { label: "管理记忆", run: () => settings("memory") };
      default:
        return undefined;
    }
  }

  const breakdown = useMemo(() => {
    const groups = new Map<Group["kind"], Group[]>();
    for (const row of data?.groups || []) {
      const group = groups.get(row.kind) || [];
      group.push(row);
      groups.set(row.kind, group);
    }
    return Array.from(groups, ([kind, locations]) => ({
      kind,
      locations,
      bytes: locations.reduce((sum, row) => sum + row.bytes, 0),
    })).sort((a, b) => b.bytes - a.bytes);
  }, [data]);
  const total = breakdown.reduce((sum, group) => sum + group.bytes, 0);
  const matches = (row: { id: string; name: string }) =>
    (row.name + " " + row.id).toLowerCase().includes(query.trim().toLowerCase());
  const sessions = (data?.sessions || [])
    .filter(matches)
    .map((entry) => ({
      entry,
      bytes: (Object.keys(fields) as Field[]).reduce((sum, key) => sum + entry[key], 0),
    }))
    .sort((a, b) => b.bytes - a.bytes || b.entry.updatedAt - a.entry.updatedAt);
  const tasks = (data?.tasks || [])
    .filter((row) => matches(row) || (!!row.sessionId && !!query && row.sessionId.includes(query)))
    .sort((a, b) => b.workspace + b.record - a.workspace - a.record || b.updatedAt - a.updatedAt);

  function switchView(next: typeof view, filter = "") {
    setView(next);
    setQuery(filter);
    setLimit(25);
  }

  return (
    <section className="storage-page">
      <div className="settings-heading">
        <div>
          <h1>存储空间</h1>
          <p>查看这台电脑上的 Lumo 数据，定位占用空间的会话和任务。</p>
        </div>
        <RefreshButton
          className="secondary"
          loading={busy}
          onRefresh={() => run(() => refresh(true))}
          size={15}
        >
          刷新统计
        </RefreshButton>
      </div>
      {!data && busy && (
        <p className="storage-scanning" role="status">
          <Loader2 className="spin" size={16} /> 正在统计磁盘占用…
        </p>
      )}
      {data && (
        <>
          <section className="storage-overview" aria-label="空间用量">
            <div className="storage-summary">
              <div>
                <span className="storage-caption">
                  <HardDrive size={15} /> 本机已用
                </span>
                <strong>{size(total)}</strong>
              </div>
              <span className="storage-caption">
                更新于 {new Date(data.scannedAt).toLocaleTimeString("zh-CN")}
              </span>
            </div>
            <div className="storage-bar" aria-hidden="true">
              {breakdown.map(({ kind, bytes }) => (
                <span key={kind} style={{ flexGrow: bytes, background: categories[kind][1] }} />
              ))}
            </div>
            <div className="storage-legend">
              {breakdown.map(({ kind, bytes }) => (
                <div key={kind}>
                  <span className="storage-dot" style={{ background: categories[kind][1] }} />
                  <span>{categories[kind][0]}</span>
                  <strong>{size(bytes)}</strong>
                </div>
              ))}
            </div>
          </section>
          <section className="storage-actions" aria-label="清理与整理">
            <div>
              <h2>清理与整理</h2>
              <p>
                {data.database
                  ? "数据库空闲页 " +
                    size(data.database.unusedBytes) +
                    " · 写入日志 (WAL) " +
                    size(data.database.walBytes)
                  : "可按保留规则清理过期日志和应用缓存。"}
              </p>
            </div>
            <div className="storage-buttons">
              <Button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  cleanup(
                    "清理过期数据",
                    "按现有保留规则清理过期日志、可重建缓存和旧插件版本，并尝试回收写入日志空间。会话、附件和任务数据会保留。",
                    async () => {
                      const report = await call<Report>("maintain_storage");
                      if (report.errors.length) message(report.errors.join("；"), "error");
                      return (
                        "已清理 " +
                        report.removedFiles +
                        " 个文件，回收 " +
                        size(report.reclaimedBytes + report.walReclaimedBytes) +
                        "。"
                      );
                    },
                  )
                }
              >
                <Trash2 size={14} /> 清理过期数据
              </Button>
              {data.diskCacheCleanup && breakdown.some((group) => group.kind === "webCache") && (
                <Button className="secondary" disabled={busy} onClick={clearWebCache}>
                  清理网页缓存
                </Button>
              )}
              {data.database && data.database.unusedBytes + data.database.walBytes > 0 && (
                <Button className="secondary" disabled={busy} onClick={compactDatabase}>
                  整理数据库
                </Button>
              )}
            </div>
          </section>
          {data.payloadAudit && (
            <p className="storage-caption">
              当前会话引用 {data.payloadAudit.currentFiles} 份正文，另有{" "}
              {data.payloadAudit.backupFiles} 份由备份引用（{size(data.payloadAudit.backupBytes)}
              ）。
              {data.payloadAudit.unclassifiedFiles > 0 && (
                <>
                  还有 {data.payloadAudit.unclassifiedFiles} 份（
                  {size(data.payloadAudit.unclassifiedBytes)}）可能用于恢复，已保留。
                </>
              )}
            </p>
          )}
          {(data.skipped > 0 || data.warnings.length > 0) && (
            <details className="storage-warnings">
              <summary>部分数据暂未统计</summary>
              {data.skipped > 0 && <p>有 {data.skipped} 处文件或目录无法读取。</p>}
              {data.warnings.map((warning, index) => (
                <p key={index}>{warning}</p>
              ))}
            </details>
          )}
          <div className="storage-toolbar">
            <div className="storage-views" role="group" aria-label="存储明细视图">
              {(
                [
                  ["locations", "目录"],
                  ["sessions", "会话"],
                  ["tasks", "任务"],
                ] as const
              ).map(([key, label]) => (
                <Button key={key} aria-pressed={view === key} onClick={() => switchView(key)}>
                  {label}
                </Button>
              ))}
            </div>
            {view !== "locations" && (
              <SearchInput
                aria-label={view === "sessions" ? "搜索会话" : "搜索任务"}
                placeholder={view === "sessions" ? "搜索会话名称或 ID" : "搜索任务名称或 ID"}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setLimit(25);
                }}
              />
            )}
          </div>
          {view === "locations" && (
            <div className="storage-rows">
              {data.groups.map((group) => {
                const action = directoryAction(group);
                return (
                  <div className="storage-row" key={group.kind + group.path}>
                    <div>
                      <strong>{categories[group.kind][0]}</strong>
                      <span className="storage-path" title={group.path}>
                        {group.path || "各项目的 .lumo/sessions 目录"}
                      </span>
                    </div>
                    {action && (
                      <Button className="secondary" disabled={busy} onClick={action.run}>
                        {action.label}
                      </Button>
                    )}
                    <span className="storage-number">{size(group.bytes)}</span>
                  </div>
                );
              })}
              {!data.groups.length && <Empty title="暂无存储数据" />}
            </div>
          )}
          {view === "sessions" && (
            <>
              <p className="storage-caption">
                会话大小包含记录估算和共享文件。任务工作区也可在任务视图查看。
              </p>
              <div className="storage-rows">
                {sessions.slice(0, limit).map(({ entry, bytes }) => (
                  <div className="storage-row" key={entry.id}>
                    <div>
                      <strong title={entry.name}>{entry.name || "未命名会话"}</strong>
                      <span className="storage-caption">
                        {entry.archived && "已归档 · "}
                        {(Object.keys(fields) as Field[])
                          .filter((key) => entry[key] > 0)
                          .map((key) => fields[key] + " " + size(entry[key]))
                          .join(" · ")}
                      </span>
                    </div>
                    <Button className="secondary" onClick={() => openSession(entry.id)}>
                      打开会话 <ArrowUpRight size={13} />
                    </Button>
                    <span className="storage-number">{size(bytes)}</span>
                  </div>
                ))}
                {!sessions.length && <Empty title="没有匹配的会话" />}
              </div>
              {sessions.length > limit && (
                <Button className="secondary storage-more" onClick={() => setLimit(limit + 25)}>
                  显示更多会话
                </Button>
              )}
            </>
          )}
          {view === "tasks" && (
            <div className="storage-rows">
              {tasks.slice(0, limit).map((task) => (
                <div className="storage-row" key={task.id}>
                  <div>
                    <strong title={task.name}>{task.name}</strong>
                  </div>
                  <div className="storage-buttons">
                    {task.sessionId &&
                      data.sessions.some((session) => session.id === task.sessionId) && (
                        <Button
                          className="secondary"
                          onClick={() => switchView("sessions", task.sessionId)}
                        >
                          关联会话
                        </Button>
                      )}
                    <Button
                      className="secondary"
                      onClick={() =>
                        useHub.getState().update({ page: "inbox", inboxTargetId: task.id })
                      }
                    >
                      打开任务 <ArrowUpRight size={13} />
                    </Button>
                    {task.releasable && task.workspace > 0 && (
                      <Button
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          cleanup(
                            "释放工作区",
                            "释放「" +
                              task.name +
                              "」的工作区。Lumo 会先保存可恢复的成果，再检查目录归属、活动进程与文件变更。",
                            async () => {
                              const current = await taskInbox.get(task.id);
                              await taskInbox.action(current, { action: "release" });
                              return "工作区已释放，任务记录与保存的成果可从任务详情查看。";
                            },
                          )
                        }
                      >
                        释放工作区
                      </Button>
                    )}
                  </div>
                  <span className="storage-number storage-caption">
                    工作区 {size(task.workspace)}
                    <br />
                    任务记录 {size(task.record)}
                  </span>
                </div>
              ))}
              {!tasks.length && <Empty title="没有匹配的任务" />}
              {tasks.length > limit && (
                <Button className="secondary storage-more" onClick={() => setLimit(limit + 25)}>
                  显示更多任务
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
