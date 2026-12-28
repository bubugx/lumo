import { getLocale, t as translate } from "../lib/i18n";
import { Button, Empty, SearchInput, confirmAction, message } from "@lumo/ui";
import { Channel } from "@tauri-apps/api/core";
import { ArrowUpRight, HardDrive, Loader2, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { call, desktop, errorText, uid } from "../lib/bridge";
import { leaveComputerSession } from "../lib/computer-workspace";
import type { SettingsTab } from "../lib/settings-navigation";
import { useHub } from "../lib/store";
import { taskInbox } from "../lib/task-inbox";
import { RefreshButton } from "./RefreshButton";
import "./StorageSettings.less";

const categories = {
  get sessions() {
    return [translate("会话与文件", "Session and files"), "#6557a7"];
  },
  get workspaces() {
    return [translate("任务工作区", "Mission area"), "#2e8588"];
  },
  get database() {
    return [translate("数据库", "Database"), "#567bb3"];
  },
  get agents() {
    return [translate("Agent 状态", "Agent Status"), "#b17635"];
  },
  get instances() {
    return [translate("其他 Lumo 实例", "Other Lumo Examples"), "#8b7865"];
  },
  get components() {
    return [translate("插件与运行组件", "Plugins and running components"), "#8b669b"];
  },
  get backups() {
    return [translate("备份", "Backup"), "#627997"];
  },
  get maintenance() {
    return [translate("日志与应用缓存", "Log and Application Cache"), "#758d57"];
  },
  get projectFiles() {
    return [translate("项目内的会话文件", "Are session files within projects"), "#6996ab"];
  },
  get webCache() {
    return [translate("WebKit 磁盘缓存", "WebKit disk cache"), "#ad634d"];
  },
  get systemCache() {
    return [translate("系统应用缓存", "System Application Cache"), "#a1815e"];
  },
  get systemData() {
    return [translate("系统应用数据", "System application data"), "#6e7889"];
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
    return translate("会话记录", "Session record");
  },
  get events() {
    return translate("数据库事件", "Database events");
  },
  get payloads() {
    return translate("消息正文", "Message body");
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
    return translate("Agent 历史", "Agent history");
  },
  get diagnostics() {
    return translate("执行追踪", "Execute Track");
  },
  get shared() {
    return translate("共享文件", "Share files");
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
      translate("清理临时文件", "Clear temporary files"),
      translate(
        "清除闲置会话和已退出客户端留下的临时文件。仍在使用的目录会保留。",
        "Clears idle sessions and temporary files left by an exit client. The directory that is still in use will be retained.",
      ),
    ];
  },
  get logs() {
    return [
      translate("清理诊断日志", "Cleanup diagnostic logs"),
      translate("清除本机客户端的诊断日志。", "Clear the diagnostic logs of the local client."),
    ];
  },
  get traces() {
    return [
      translate("清理执行追踪", "Clean-up execution tracking"),
      translate("清除已结束的执行追踪日志。", "Clear the completed implementation tracking log."),
    ];
  },
  get cache() {
    return [
      translate("清理应用缓存", "Clear application cache"),
      translate("清除可重建的本机应用缓存。", "Clears a recyclable application cache."),
    ];
  },
  get agentCache() {
    return [
      translate("清理 Agent 缓存", "Clear Agent Cache."),
      translate(
        "按保留规则清除过期的 Agent Shell 快照。",
        "Clear the expired Agent Shell snapshots according to the reservation rule.",
      ),
    ];
  },
  get speech() {
    return [
      translate("清理语音缓存", "Clear voice cache"),
      translate(
        "清除语音识别的辅助文件，下次使用时重新生成。",
        "Clears speech recognition support files and recreates them next time they are used.",
      ),
    ];
  },
  get backups() {
    return [
      translate("删除备份", "Delete backup"),
      translate(
        "永久删除此目录下的备份，届时将无法使用这些副本恢复。",
        "Delete the backups from this directory permanently, and it will not be possible to restore them with these copies.",
      ),
    ];
  },
  get storageBackups() {
    return [
      translate("删除迁移备份", "Delete migration backups"),
      translate(
        "永久删除旧存储的迁移备份，届时将无法使用这些副本恢复。",
        "Permanently remove the old stored migration backup, which will not be restored with these copies.",
      ),
    ];
  },
  get resourceTrash() {
    return [
      translate("清空资源回收目录", "Empty Resource Recovery Directory"),
      translate(
        "永久删除资源回收目录中的文件。",
        "Deletes files from the resource recovery directory permanently.",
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
const scanPhases = {
  sessions: () => translate("读取会话记录", "Reading sessions"),
  database: () => translate("统计数据库占用", "Measuring database usage"),
  directories: () => translate("扫描存储目录", "Scanning storage folders"),
  details: () => translate("统计会话和任务占用", "Measuring session and task usage"),
  backups: () => translate("核对备份引用", "Checking backup references"),
};
type Progress = { phase: keyof typeof scanPhases; completed: number; total: number | null };
type ScanUpdate =
  | { type: "progress"; data: Progress }
  | { type: "complete"; data: Inventory }
  | { type: "error"; data: string };
const initialProgress: Progress = { phase: "sessions", completed: 0, total: null };
type Report = {
  removedFiles: number;
  reclaimedBytes: number;
  walReclaimedBytes: number;
  bytesAfter?: number;
  inUse?: number;
  errors: string[];
};
type CleanupResult = string | { message?: string; refresh?: boolean } | undefined;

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
      translate(
        "会话已移除，请刷新存储统计",
        "Session has been removed, please refresh storage statistics.",
      ),
    );
    return;
  }
  leaveComputerSession();
  hub.update({ activeSession: id, activeWorkspace: session.workspaceId, page: "workbench" });
}

export default function StorageSettings() {
  const [data, setData] = useState<Inventory>();
  const [actionBusy, setActionBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | undefined>(initialProgress);
  const [scanError, setScanError] = useState("");
  const [includeBackups, setIncludeBackups] = useState(false);
  const [view, setView] = useState<"locations" | "sessions" | "tasks">("locations");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(25);
  const mounted = useRef(false);
  const pending = useRef(false);
  const inventoryScan = useRef<{ id: string; started: Promise<void> } | undefined>(undefined);
  const busy = actionBusy || !!progress;

  function refresh(includeBackupReferences = false) {
    if (!mounted.current || inventoryScan.current) return;
    const scanId = uid();
    setScanError("");
    setIncludeBackups(includeBackupReferences);
    setProgress(initialProgress);

    function finish(error = "") {
      inventoryScan.current = undefined;
      setProgress(undefined);
      setScanError(error);
    }

    const updates = desktop
      ? new Channel<ScanUpdate>((update) => {
          if (inventoryScan.current?.id !== scanId) return;
          if (update.type === "progress") {
            setProgress(update.data);
          } else if (update.type === "complete") {
            setData(update.data);
            finish();
          } else {
            finish(update.data);
          }
        })
      : undefined;
    const started = call<void>("storage_inventory", { scanId, includeBackupReferences, updates });
    inventoryScan.current = { id: scanId, started };
    return started.catch((error) => {
      if (inventoryScan.current?.id === scanId) finish(errorText(error));
    });
  }

  async function run(action: () => Promise<void>) {
    if (pending.current || inventoryScan.current) return;
    pending.current = true;
    setActionBusy(true);
    try {
      await action();
    } catch (error) {
      message(errorText(error), "error");
    } finally {
      pending.current = false;
      setActionBusy(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      const scan = inventoryScan.current;
      inventoryScan.current = undefined;
      // The start acknowledgement confirms that native has registered this ID.
      if (scan)
        void scan.started
          .then(() => call("cancel_storage_inventory", { scanId: scan.id }))
          .catch(() => {});
    };
  }, []);

  function cleanup(title: string, description: string, action: () => Promise<CleanupResult>) {
    void run(async () => {
      if (!(await confirmAction(description, { title, confirmText: title })) || !mounted.current)
        return;
      let shouldRefresh = true;
      try {
        const result = await action();
        if (typeof result === "string") {
          if (result) message(result, "success");
        } else if (result) {
          if (result.message) message(result.message, "success");
          shouldRefresh = result.refresh !== false;
        }
      } finally {
        if (shouldRefresh) void refresh(includeBackups);
      }
    });
  }

  function applyDirectoryReport(target: keyof typeof directoryActions, report: Report) {
    // Execution traces and Agent cache contribute to per-session history. A
    // group-only update would leave those details stale, so those targets use
    // the authoritative full scan below.
    if (
      target === "traces" ||
      target === "agentCache" ||
      (data?.payloadAudit && (target === "backups" || target === "storageBackups")) ||
      report.bytesAfter === undefined
    )
      return false;
    const current = data;
    const group = current?.groups.find((entry) => entry.cleanup === target);
    if (!current || !group) return false;
    setData({
      ...current,
      groups: current.groups
        .map((entry) =>
          entry.cleanup === target && entry.path === group.path
            ? { ...entry, bytes: report.bytesAfter as number }
            : entry,
        )
        .filter((entry) => entry.bytes > 0),
      scannedAt: Date.now(),
    });
    return true;
  }

  function compactDatabase() {
    cleanup(
      translate("整理数据库", "Collapse database"),
      translate(
        "回收 SQLite 空闲页与写入日志空间。请在任务空闲时整理。",
        "Recovers the free SQLite page and write log space. Please organize it when the task is free.",
      ),
      async () => {
        const report = await call<{
          reclaimedBytes: number;
          walPending: boolean;
          bytesAfter?: number;
        }>("compact_storage_database");
        const messageText =
          translate("数据库已整理，回收 ", "Databases are processed and recovered ") +
          size(report.reclaimedBytes) +
          (report.walPending
            ? translate(
                "。写入日志当前仍在使用，可稍后重试。",
                ". The writing log is currently in use and can be re-tested at a later stage.",
              )
            : "。");
        const group = data?.groups.find((entry) => entry.path.endsWith("host-runtime"));
        if (!report.walPending && report.bytesAfter !== undefined && group) {
          setData((current) =>
            current
              ? {
                  ...current,
                  groups: current.groups.map((entry) =>
                    entry.path === group.path
                      ? { ...entry, bytes: report.bytesAfter as number }
                      : entry,
                  ),
                  database: current.database
                    ? { ...current.database, unusedBytes: 0, walBytes: 0 }
                    : current.database,
                  scannedAt: Date.now(),
                }
              : current,
          );
          return { message: messageText, refresh: false };
        }
        return messageText;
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
        const bytesAfter = await call<number | null>("clear_storage_web_cache");
        const group = data?.groups.find((entry) => entry.kind === "webCache");
        const messageText = translate(
          "WebKit 已完成网页磁盘缓存清理。",
          "WebKit has completed the web disk cache cleanup.",
        );
        if (bytesAfter !== null && bytesAfter !== undefined && group) {
          setData((current) =>
            current
              ? {
                  ...current,
                  groups: current.groups
                    .map((entry) =>
                      entry.kind === group.kind && entry.path === group.path
                        ? { ...entry, bytes: bytesAfter }
                        : entry,
                    )
                    .filter((entry) => entry.bytes > 0),
                  scannedAt: Date.now(),
                }
              : current,
          );
          return { message: messageText, refresh: false };
        }
        return messageText;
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
        message(translate("部分文件清理失败", "Partial file cleanup failed"), "error", {
          details: result.errors.join("\n"),
        });
      const kept = result.inUse
        ? translate("仍在使用的文件已保留。", "Documents still in use have been retained.")
        : "";
      const locallyUpdated = result.errors.length === 0 && applyDirectoryReport(target, result);
      if (!result.removedFiles) {
        if (kept || !result.errors.length)
          message(
            kept ||
              translate("当前没有可清理的文件。", "There are no currently clean-up documents."),
            kept ? "warning" : "info",
          );
        return { refresh: !locallyUpdated };
      }
      const messageText = translate(
        "已清理 {0} 个文件，回收约 {1}。{2}",
        "{0} files have been cleaned up, and about {1} has been recycled. {2}",
        result.removedFiles,
        size(result.reclaimedBytes),
        kept,
      );
      return {
        message: messageText,
        refresh: !locallyUpdated,
      };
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
      return { label: translate("整理数据库", "Collapse database"), run: compactDatabase };
    if (group.kind === "sessions" || group.kind === "projectFiles")
      return { label: translate("查看会话", "View session"), run: () => switchView("sessions") };
    if (group.kind === "workspaces")
      return { label: translate("查看任务", "View task"), run: () => switchView("tasks") };
    switch (name) {
      case "skills":
        return { label: translate("管理 Skills", "Manage Skills"), run: () => settings("skill") };
      case "rules":
        return {
          label: translate("管理规则", "Manage rules"),
          run: () => settings("rule"),
        };
      case "mcp":
        return { label: translate("管理 MCP", "Manage MCP"), run: () => settings("mcp") };
      case "knowledge":
        return {
          label: translate("管理知识库", "Manage knowledge base"),
          run: () => settings("knowledge"),
        };
      case "plugins":
        return { label: translate("管理插件", "Manage plugins"), run: () => settings("plugins") };
      case "cli":
        return {
          label: translate("管理 Agents", "Manage Agents"),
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
              "View the Lumo data on this computer and locate sessions and tasks that occupy space.",
            )}
          </p>
        </div>
        <RefreshButton
          className="secondary"
          loading={busy}
          onRefresh={() => refresh(true)}
          size={15}
        >
          {translate("刷新统计", "Refresh statistics")}
        </RefreshButton>
      </div>
      {progress && (
        <div className="storage-scanning">
          <div className="storage-scan-heading">
            <span role="status">
              <Loader2 className="spin" size={16} aria-hidden="true" />
              {translate("正在统计存储空间", "Measuring storage usage")}
            </span>
            <span className="storage-caption">
              {translate(
                "第 {0} 步，共 {1} 步",
                "Step {0} of {1}",
                Object.keys(scanPhases).indexOf(progress.phase) + 1,
                includeBackups ? 5 : 4,
              )}
            </span>
          </div>
          <progress
            aria-label={scanPhases[progress.phase]()}
            max={progress.total || 1}
            value={progress.total ? progress.completed : undefined}
          />
          <div className="storage-scan-detail storage-caption">
            <span>{scanPhases[progress.phase]()}</span>
            {!!progress.total && (
              <span>
                {progress.completed.toLocaleString(getLocale())} /{" "}
                {progress.total.toLocaleString(getLocale())}
              </span>
            )}
          </div>
        </div>
      )}
      {scanError && (
        <p className="storage-scan-error" role="alert">
          {translate("存储统计失败。{0}", "Storage scan failed. {0}", scanError)}
        </p>
      )}
      {data && (
        <>
          <section className="storage-overview" aria-label={translate("空间用量", "Space Usage")}>
            <div className="storage-summary">
              <div>
                <span className="storage-caption">
                  <HardDrive size={15} />
                  {translate(" 本机已用", " Computer is in use")}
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
            aria-label={translate("清理与整理", "Clean up and organize")}
          >
            <div>
              <h2>{translate("清理与整理", "Clean up and organize")}</h2>
              <p>
                {data.database
                  ? translate("数据库空闲页 ", "Idle pages in database ") +
                    size(data.database.unusedBytes) +
                    translate(" · 写入日志 (WAL) ", " • Write the log (WAL) ") +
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
                    translate("清理过期数据", "Clean up expired data"),
                    translate(
                      "按现有保留规则清理过期日志、可重建缓存和旧插件版本，并尝试回收写入日志空间。会话、附件和任务数据会保留。",
                      "Clean up expired logs, rebuildable caches, and old plugin versions according to the existing retention rules, and try to reclaim journal space. Sessions, attachments, and task data are kept.",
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
                {translate(" 清理过期数据", " Clearing expired data")}
              </Button>
              {data.diskCacheCleanup && breakdown.some((group) => group.kind === "webCache") && (
                <Button className="secondary" disabled={busy} onClick={clearWebCache}>
                  {translate("清理网页缓存", "Clear web cache")}
                </Button>
              )}
              {data.database && data.database.unusedBytes + data.database.walBytes > 0 && (
                <Button className="secondary" disabled={busy} onClick={compactDatabase}>
                  {translate("整理数据库", "Collapse database")}
                </Button>
              )}
            </div>
          </section>
          {data.payloadAudit && (
            <p className="storage-caption">
              {translate("当前会话引用 ", "Current session referenced ")}
              {data.payloadAudit.currentFiles}
              {translate(" 份正文，另有", " 0 main documents, with")}{" "}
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
                  {translate("）可能用于恢复，已保留。", "May be used for restoration, retained.")}
                </>
              )}
            </p>
          )}
          {(data.skipped > 0 || data.warnings.length > 0) && (
            <details className="storage-warnings">
              <summary>{translate("部分数据暂未统计", "Partially unstatisticated")}</summary>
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
              aria-label={translate("存储明细视图", "Storage Details View")}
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
                    : translate("搜索任务", "Search tasks")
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
                            "Each project's .lumo/sessions directory",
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
                        {entry.name || translate("未命名会话", "Unnamed Session")}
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
                  <Empty title={translate("没有匹配的会话", "No match session")} />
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
                          {translate("关联会话", "Associated session")}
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
                                ". Lumo will first save the recoverable results and then check for directory belongings, active processes and file changes.",
                              ),
                            async () => {
                              const current = await taskInbox.get(task.id);
                              await taskInbox.action(current, { action: "release" });
                              return translate(
                                "工作区已释放，任务记录与保存的成果可从任务详情查看。",
                                "The workspace has been released and mission records and saved results can be seen from the details of the mission.",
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
                  {translate("显示更多任务", "Show More Tasks")}
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
