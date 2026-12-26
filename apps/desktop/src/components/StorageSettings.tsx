import { getLocale, t as translate } from "../lib/i18n";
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
  get sessions() {
    return [translate("会话与文件", "Sessions and Files"), "#6557a7"];
  },
  get workspaces() {
    return [translate("任务工作区", "Mission area"), "#2e8588"];
  },
  get database() {
    return [translate("数据库", "Database"), "#567bb3"];
  },
  get agents() {
    return [translate("Agent 状态", "Storage Settings are agent status"), "#b17635"];
  },
  get instances() {
    return [translate("其他 Lumo 实例", "Storage Settings are other Lumo instances"), "#8b7865"];
  },
  get components() {
    return [translate("插件与运行组件", "Storage Settings are plugin and running components"), "#8b669b"];
  },
  get backups() {
    return [translate("备份", "Backup"), "#627997"];
  },
  get maintenance() {
    return [translate("日志与应用缓存", "Storage Settings are logs and application cache"), "#758d57"];
  },
  get projectFiles() {
    return [translate("项目内的会话文件", "Storage Settings are session files within projects"), "#6996ab"];
  },
  get webCache() {
    return [translate("WebKit 磁盘缓存", "Storage Settings are WebKit disk cache"), "#ad634d"];
  },
  get systemCache() {
    return [translate("系统应用缓存", "Storage Settings are system application cache"), "#a1815e"];
  },
  get systemData() {
    return [translate("系统应用数据", "Storage Settings are system application data"), "#6e7889"];
  },
  get scratch() {
    return [translate("临时执行文件", "Interim implementation document"), "#a38742"];
  },
  get other() {
    return [translate("其他应用数据", "Other application data"), "#8b8b93"];
  },
} as const;
const fields = {
  get snapshot() {
    return translate("会话记录", "Session Record");
  },
  get events() {
    return translate("数据库事件", "Database Events");
  },
  get payloads() {
    return translate("消息正文", "Message Body");
  },
  get attachments() {
    return translate("附件", "Attachment");
  },
  get artifacts() {
    return translate("产物", "Artifact");
  },
  get workspace() {
    return translate("任务工作区", "Mission area");
  },
  get agent() {
    return translate("Agent 历史", "Agent History");
  },
  get diagnostics() {
    return translate("执行追踪", "Execute Track");
  },
  get shared() {
    return translate("共享文件", "Share File");
  },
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
  get scratch() {
    return [
      translate("清理临时文件", "Storage Settings Clear temporary files"),
      translate(
        "清除闲置会话和已退出客户端留下的临时文件。仍在使用的目录会保留。",
        "Clear idle sessions and temporary files left by exited clients. Directories in use will be retained.",
      ),
    ];
  },
  get logs() {
    return [
      translate("清理诊断日志", "Storage Settings Clear diagnostic logs"),
      translate("清除本机客户端的诊断日志。", "Clear the diagnostic logs of the local client."),
    ];
  },
  get traces() {
    return [
      translate("清理执行追踪", "Storage Settings Clear execution tracking"),
      translate("清除已结束的执行追踪日志。", "Clear the execution tracking logs of completed tasks."),
    ];
  },
  get cache() {
    return [
      translate("清理应用缓存", "Storage Settings Clear application cache"),
      translate("清除可重建的本机应用缓存。", "Clear the local application cache of the rebuilt native app."),
    ];
  },
  get agentCache() {
    return [
      translate("清理 Agent 缓存", "Storage Settings Clear agent cache"),
      translate(
        "按保留规则清除过期的 Agent Shell 快照。",
        "Expiring Agent Shell snapshots will be automatically cleared according to retention rules.",
      ),
    ];
  },
  get speech() {
    return [
      translate("清理语音缓存", "Storage Settings Clear voice cache"),
      translate(
        "清除语音识别的辅助文件，下次使用时重新生成。",
        "Clears speech recognition support files and recreates them next time they are used.",
      ),
    ];
  },
  get backups() {
    return [
      translate("删除备份", "Remove Backup"),
      translate(
        "永久删除此目录下的备份，届时将无法使用这些副本恢复。",
        "After deleting backups in this directory, they will no longer be usable to restore them.",
      ),
    ];
  },
  get storageBackups() {
    return [
      translate("删除迁移备份", "Storage Settings Delete migration backups"),
      translate(
        "永久删除旧存储的迁移备份，届时将无法使用这些副本恢复。",
        "After enabling migration backups, old storage backups will no longer be usable to restore them.",
      ),
    ];
  },
  get resourceTrash() {
    return [
      translate("清空资源回收目录", "Storage Settings Empty resource recycle bin"),
      translate(
        "永久删除资源回收目录中的文件。",
        "Permanently delete files from the recycle directory of the resource.",
      ),
    ];
  },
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
    new Intl.NumberFormat(getLocale(), { maximumFractionDigits: power > 1 ? 2 : 0 }).format(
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
    hub.notify(
      translate("会话已移除，请刷新存储统计", "Session has been removed, please refresh storage statistics."),
    );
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
          message(
            translate("刷新统计失败。 ", "Storage Settings Refresh statistics failed. ") + errorText(error),
            "error",
          );
        });
      }
    });
  }

  function compactDatabase() {
    cleanup(
      translate("整理数据库", "Storage Settings"),
      translate(
        "回收 SQLite 空闲页与写入日志空间。请在任务空闲时整理。",
        "Recycle idle SQLite pages and write logs. Please tidy up when the task is idle.",
      ),
      async () => {
        const report = await call<{ reclaimedBytes: number; walPending: boolean }>(
          "compact_storage_database",
        );
        return (
          translate("数据库已整理，回收 ", "Storage Settings Database tidied, reclaimed ") +
          size(report.reclaimedBytes) +
          (report.walPending
            ? translate(
                "。写入日志当前仍在使用，可稍后重试。",
                ". The writing log is currently in use and can be re-tested at a later stage.",
              )
            : "。")
        );
      },
    );
  }

  function clearWebCache() {
    cleanup(
      translate("清理网页缓存", "Clear web cache"),
      translate(
        "清除 WebKit 网页磁盘缓存，保留登录状态与网站数据。下次打开网页时会重新下载缓存。",
        "Clear WebKit web disk cache, retaining login status and website data. The next time you open a webpage, it will be re-downloaded.",
      ),
      async () => {
        await call("clear_storage_web_cache");
        return translate(
          "WebKit 已完成网页磁盘缓存清理。",
          "WebKit has completed the web disk cache cleanup.",
        );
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
        message(translate("部分文件清理失败", "Storage Settings Partial file cleanup failed"), "error", {
          details: result.errors.join("\n"),
        });
      const kept = result.inUse
        ? translate("仍在使用的文件已保留。", "Storage Settings Retained files in use")
        : "";
      if (!result.removedFiles) {
        if (kept || !result.errors.length)
          message(
            kept ||
              translate("当前没有可清理的文件。", "Storage Settings No files to clear currently"),
            kept ? "warning" : "info",
          );
        return;
      }
      return translate(
        "已清理 {0} 个文件，回收约 {1}。{2}",
        "{0} files have been cleared and some {1} recovered. {2}",
        result.removedFiles,
        size(result.reclaimedBytes),
        kept,
      );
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
      return { label: translate("清理网页缓存", "Clear web cache"), run: clearWebCache };
    if (name === "host-runtime" && data?.database)
      return { label: translate("整理数据库", "Storage Settings"), run: compactDatabase };
    if (group.kind === "sessions" || group.kind === "projectFiles")
      return { label: translate("查看会话", "View session"), run: () => switchView("sessions") };
    if (group.kind === "workspaces")
      return { label: translate("查看任务", "View tasks"), run: () => switchView("tasks") };
    switch (name) {
      case "skills":
        return { label: translate("管理 Skills", "Storage Settings Manage Skills"), run: () => settings("skill") };
      case "rules":
        return {
          label: translate("管理规则", "Administrative rules"),
          run: () => settings("rule"),
        };
      case "mcp":
        return { label: translate("管理 MCP", "Storage Settings Manage MCP"), run: () => settings("mcp") };
      case "knowledge":
        return {
          label: translate("管理知识库", "Management knowledge base"),
          run: () => settings("knowledge"),
        };
      case "plugins":
        return { label: translate("管理插件", "Manage Plugins"), run: () => settings("plugins") };
      case "cli":
        return {
          label: translate("管理 Agents", "Storage Settings Manage Agents"),
          run: () => settings("agents"),
        };
      case "memory":
        return { label: translate("管理记忆", "Manage memory"), run: () => settings("memory") };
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
          <h1>{translate("存储空间", "Storage")}</h1>
          <p>
            {translate(
              "查看这台电脑上的 Lumo 数据，定位占用空间的会话和任务。",
              "View Lumo data on this computer, locate sessions and tasks occupying space.",
            )}
          </p>
        </div>
        <RefreshButton
          className="secondary"
          loading={busy}
          onRefresh={() => run(() => refresh(true))}
          size={15}
        >
          {translate("刷新统计", "Refresh Statistics")}
        </RefreshButton>
      </div>
      {!data && busy && (
        <p className="storage-scanning" role="status">
          <Loader2 className="spin" size={16} />
          {translate(" 正在统计磁盘占用…", " Storage Settings Currently counting disk usage…")}
        </p>
      )}
      {data && (
        <>
          <section className="storage-overview" aria-label={translate("空间用量", "Space Usage")}>
            <div className="storage-summary">
              <div>
                <span className="storage-caption">
                  <HardDrive size={15} />
                  {translate(" 本机已用", " We're using the machine.")}
                </span>
                <strong>{size(total)}</strong>
              </div>
              <span className="storage-caption">
                {translate("更新于 ", "Update on ")}
                {new Date(data.scannedAt).toLocaleTimeString(getLocale())}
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
          <section
            className="storage-actions"
            aria-label={translate("清理与整理", "Cleaning and sorting")}
          >
            <div>
              <h2>{translate("清理与整理", "Cleaning and sorting")}</h2>
              <p>
                {data.database
                  ? translate("数据库空闲页 ", "Storage Settings Idle pages in database ") +
                    size(data.database.unusedBytes) +
                    translate(" · 写入日志 (WAL) ", " · Write Ahead Log (WAL) ") +
                    size(data.database.walBytes)
                  : translate(
                      "可按保留规则清理过期日志和应用缓存。",
                      "Expired logs and application caches may be cleared in accordance with the retention rules.",
                    )}
              </p>
            </div>
            <div className="storage-buttons">
              <Button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  cleanup(
                    translate("清理过期数据", "Storage Settings Clearing expired data"),
                    translate(
                      "按现有保留规则清理过期日志、可重建缓存和旧插件版本，并尝试回收写入日志空间。会话、附件和任务数据会保留。",
                      "Clear expired logs, rebuild caches, and recycle old plugin versions, trying to recover write log space. Sessions, attachments, and task data will be retained.",
                    ),
                    async () => {
                      const report = await call<Report>("maintain_storage");
                      if (report.errors.length) message(report.errors.join("；"), "error");
                      return (
                        translate("已清理 ", "Cleared ") +
                        report.removedFiles +
                        translate(" 个文件，回收 ", " File, recovery ") +
                        size(report.reclaimedBytes + report.walReclaimedBytes) +
                        "。"
                      );
                    },
                  )
                }
              >
                <Trash2 size={14} />
                {translate(" 清理过期数据", " Storage Settings Clearing expired data")}
              </Button>
              {data.diskCacheCleanup && breakdown.some((group) => group.kind === "webCache") && (
                <Button className="secondary" disabled={busy} onClick={clearWebCache}>
                  {translate("清理网页缓存", "Clear web cache")}
                </Button>
              )}
              {data.database && data.database.unusedBytes + data.database.walBytes > 0 && (
                <Button className="secondary" disabled={busy} onClick={compactDatabase}>
                  {translate("整理数据库", "Storage Settings")}
                </Button>
              )}
            </div>
          </section>
          {data.payloadAudit && (
            <p className="storage-caption">
              {translate("当前会话引用 ", "Storage Settings Current session referenced ")}
              {data.payloadAudit.currentFiles}
              {translate(" 份正文，另有", " It's a text. There's another one.")}{" "}
              {data.payloadAudit.backupFiles}
              {translate(" 份由备份引用（", " Copy by Backup Quoting (")}
              {size(data.payloadAudit.backupBytes)}
              ）。
              {data.payloadAudit.unclassifiedFiles > 0 && (
                <>
                  {translate("还有 ", "And... ")}
                  {data.payloadAudit.unclassifiedFiles}
                  {translate(" 份（", " minutes (%)")}
                  {size(data.payloadAudit.unclassifiedBytes)}
                  {translate("）可能用于恢复，已保留。", " They may be used for recovery and are retained.")}
                </>
              )}
            </p>
          )}
          {(data.skipped > 0 || data.warnings.length > 0) && (
            <details className="storage-warnings">
              <summary>{translate("部分数据暂未统计", "Storage Settings Part of data not yet counted")}</summary>
              {data.skipped > 0 && (
                <p>
                  {translate("有 ", "Yes. ")}
                  {data.skipped}
                  {translate(" 处文件或目录无法读取。", " Files or directories cannot be read.")}
                </p>
              )}
              {data.warnings.map((warning, index) => (
                <p key={index}>{warning}</p>
              ))}
            </details>
          )}
          <div className="storage-toolbar">
            <div
              className="storage-views"
              role="group"
              aria-label={translate("存储明细视图", "Storage details view")}
            >
              {(
                [
                  ["locations", translate("目录", "Folder")],
                  ["sessions", translate("会话", "Session")],
                  ["tasks", translate("任务", "Task")],
                ] as const
              ).map(([key, label]) => (
                <Button key={key} aria-pressed={view === key} onClick={() => switchView(key)}>
                  {label}
                </Button>
              ))}
            </div>
            {view !== "locations" && (
              <SearchInput
                aria-label={
                  view === "sessions"
                    ? translate("搜索会话", "Search Session")
                    : translate("搜索任务", "StorageSettings search tasks")
                }
                placeholder={
                  view === "sessions"
                    ? translate("搜索会话名称或 ID", "Search by session name or ID")
                    : translate("搜索任务名称或 ID", "Search by task name or ID")
                }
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
                        {group.path ||
                          translate(
                            "各项目的 .lumo/sessions 目录",
                            "Projects.lumo/sessions Contents",
                          )}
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
              {!data.groups.length && (
                <Empty title={translate("暂无存储数据", "No storage data")} />
              )}
            </div>
          )}
          {view === "sessions" && (
            <>
              <p className="storage-caption">
                {translate(
                  "会话大小包含记录估算和共享文件。任务工作区也可在任务视图查看。",
                  "Session size includes estimated records and shared files. Task workspaces can also be viewed in the task view.",
                )}
              </p>
              <div className="storage-rows">
                {sessions.slice(0, limit).map(({ entry, bytes }) => (
                  <div className="storage-row" key={entry.id}>
                    <div>
                      <strong title={entry.name}>
                        {entry.name || translate("未命名会话", "StorageSettings unnamed session")}
                      </strong>
                      <span className="storage-caption">
                        {entry.archived && translate("已归档 · ", "Archived · ")}
                        {(Object.keys(fields) as Field[])
                          .filter((key) => entry[key] > 0)
                          .map((key) => fields[key] + " " + size(entry[key]))
                          .join(" · ")}
                      </span>
                    </div>
                    <Button className="secondary" onClick={() => openSession(entry.id)}>
                      {translate("打开会话 ", "Open Session ")}
                      <ArrowUpRight size={13} />
                    </Button>
                    <span className="storage-number">{size(bytes)}</span>
                  </div>
                ))}
                {!sessions.length && (
                  <Empty title={translate("没有匹配的会话", "No matching session found in Storage Settings.")} />
                )}
              </div>
              {sessions.length > limit && (
                <Button className="secondary storage-more" onClick={() => setLimit(limit + 25)}>
                  {translate("显示更多会话", "Show more sessions")}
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
                          {translate("关联会话", "Association Session")}
                        </Button>
                      )}
                    <Button
                      className="secondary"
                      onClick={() =>
                        useHub.getState().update({ page: "inbox", inboxTargetId: task.id })
                      }
                    >
                      {translate("打开任务 ", "Open Task ")}
                      <ArrowUpRight size={13} />
                    </Button>
                    {task.releasable && task.workspace > 0 && (
                      <Button
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          cleanup(
                            translate("释放工作区", "Release workspace"),
                            translate("释放「", "Release") +
                              task.name +
                              translate(
                                "」的工作区。Lumo 会先保存可恢复的成果，再检查目录归属、活动进程与文件变更。",
                                "The workspace of Lumo. Lumo will first save recoverable deliverables, then check directory ownership, activity, and file changes.",
                              ),
                            async () => {
                              const current = await taskInbox.get(task.id);
                              await taskInbox.action(current, { action: "release" });
                              return translate(
                                "工作区已释放，任务记录与保存的成果可从任务详情查看。",
                                "Workspace has been released, session records and saved deliverables can be viewed in task details.",
                              );
                            },
                          )
                        }
                      >
                        {translate("释放工作区", "Release workspace")}
                      </Button>
                    )}
                  </div>
                  <span className="storage-number storage-caption">
                    {translate("工作区 ", "Working area ")}
                    {size(task.workspace)}
                    <br />
                    {translate("任务记录 ", "Task Record ")}
                    {size(task.record)}
                  </span>
                </div>
              ))}
              {!tasks.length && <Empty title={translate("没有匹配的任务", "No matching tasks")} />}
              {tasks.length > limit && (
                <Button className="secondary storage-more" onClick={() => setLimit(limit + 25)}>
                  {translate("显示更多任务", "Show more tasks")}
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
