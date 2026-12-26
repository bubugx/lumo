import { getLocale, t as translate } from "../lib/i18n";
import { useComputerWorkspace } from "../lib/computer-workspace";
import { isComputerSessionExecution } from "../lib/computer-tasks";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import {
  Button,
  Checkbox,
  Empty,
  ErrorState,
  SearchInput,
  Textarea,
  confirmAction,
  message,
} from "@lumo/ui";
import {
  Activity,
  ArrowUpRight,
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Filter,
  Folder,
  Inbox,
  ListTodo,
  MessageSquare,
  Maximize2,
  Minimize2,
  PanelLeft,
  Plus,
  Cable,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import {
  taskInboxWorkspaceIds,
  taskInboxMissing,
  taskInboxNoteText,
  taskInboxStage,
  taskInboxStatus,
  taskSourceLabel,
  type TaskInboxDraft,
  type TaskInboxAction,
  type TaskAutomationSettings,
  type TaskDefaultsSettings,
  type TaskInboxItem,
} from "@lumo/protocol/task-inbox";
import { useHub } from "../lib/store";
import { errorText, uid } from "../lib/bridge";
import { inboxDraft as localInboxDraft } from "../lib/task-inbox";
import {
  routedTaskInbox as taskInbox,
  computerTaskClient,
  computerTaskDraft,
  computerTaskPageSnapshot,
  computerTaskCatalog,
  useComputerTaskPage,
} from "../lib/computer-tasks";
import { computerObjectId, computerReference } from "../lib/computer-identity";
import {
  computerName,
  leaveComputerSession,
  openComputerSession,
  useComputerConnection,
} from "../lib/computer-workspace";
import {
  ComputerPageStatus,
  ComputerScopePicker,
  useComputerPageStatus,
} from "./ComputerScopePicker";
import { ComputerConversation } from "./ComputerConversation";
import { ConversationSessionScope } from "../lib/conversation-scope";
import { computerTaskUnavailable as taskInboxExecutionUnavailable } from "../lib/computer-tasks";
import { taskInboxNeedsAttention as isAttention } from "../lib/task-inbox-attention";
import { Menu, Select } from "./Select";
import { Popover } from "./Popover";
import { Modal } from "./Modal";
import { TaskInboxSources } from "./TaskInboxSources";
import { RefreshButton } from "./RefreshButton";
import {
  TaskInboxBoard,
  inboxStages,
  inboxStageName,
  taskQueueMenuItems,
  type InboxBoardStage,
  type TaskBoardMove,
} from "./TaskInboxBoard";
import {
  TaskAutomationToolbar,
  TaskRoleFields,
  TaskSettingSection,
  defaultTaskAutomation,
} from "./TaskAutomation";
import { TaskInboxFields } from "./TaskInboxFields";
import { TaskSessionLink } from "./TaskSessionLink";
import { ComposerAttachments } from "./ComposerAttachments";
import { ComposerAttachmentList } from "@lumo/ui/composer";
import { TaskInboxRecordedDelivery } from "./TaskInboxRecordedDelivery";
import { TaskInboxArtifactPreview } from "./TaskInboxArtifactPreview";
import { TaskInboxDeliveryPreview } from "./TaskInboxDeliveryPreview";
import { TaskInboxResources } from "./TaskInboxResources";
import { TaskInboxTimeline } from "./TaskInboxTimeline";
import { Conversation } from "./Conversation";
import { MessageMarkdown } from "./MessageMarkdown";
import { ResizeHandle } from "./ResizeHandle";
import "./TaskInbox.less";
import { taskBoardStageOrder, moveTaskBoardStage } from "../lib/task-board-columns";

type View = "all" | "attention" | "running" | "review" | "done" | "archived";
type DetailTab = "task" | "session" | "source" | "resources";
function taskDetailTab(item: TaskInboxItem, currentSessionId?: string): DetailTab {
  return !item.recordedStage &&
    item.executionLinked &&
    item.sessionId &&
    item.sessionId !== currentSessionId &&
    (item.executionWaiting || ["running", "review", "done"].includes(taskInboxStage(item)))
    ? "session"
    : "task";
}
type Preferences = {
  hidden: InboxBoardStage[];
  order: InboxBoardStage[];
  sidebar: boolean;
  sidebarWidth: number;
  detailWidth: number;
};
const preferenceKey = "lumo.task-board.preferences.v1";
function preferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) || "{}");
    return {
      order: taskBoardStageOrder(saved.order),
      hidden: Array.isArray(saved.hidden)
        ? saved.hidden.filter((id: InboxBoardStage) => inboxStages.some((stage) => stage.id === id))
        : [],
      sidebar: saved.sidebar !== false,
      sidebarWidth: Number.isFinite(saved.sidebarWidth)
        ? Math.max(180, Math.min(420, saved.sidebarWidth))
        : 220,
      detailWidth: Number.isFinite(saved.detailWidth)
        ? Math.max(445, Math.min(1400, saved.detailWidth))
        : 760,
    };
  } catch {
    return {
      order: taskBoardStageOrder(undefined),
      hidden: [],
      sidebar: true,
      sidebarWidth: 220,
      detailWidth: 760,
    };
  }
}
const viewNames: Record<View, string> = {
  get all() {
    return translate("全部任务", "All Tasks");
  },
  get archived() {
    return translate("已归档", "Archived");
  },
  get attention() {
    return translate("需要我处理", "Need My Attention");
  },
  get running() {
    return translate("执行中的任务", "Task Inbox Tasks in progress");
  },
  get review() {
    return translate("待审核", "In review");
  },
  get done() {
    return translate("已完成", "Done");
  },
};

type TaskPanel = {
  taskId: string;
  sessionId?: string;
  openRevision?: number;
  visible: boolean;
  onClose: () => void;
};

export function TaskInboxPage() {
  const scope = useComputerWorkspace((state) => state.scopes.tasks);
  return <TaskInboxWorkspace key={scope} />;
}

export function TaskInboxPanel(props: TaskPanel) {
  return <TaskInboxWorkspace panel={props} />;
}

function TaskInboxWorkspace({ panel }: { panel?: TaskPanel }) {
  const localHub = useHub();
  const computerPage = useComputerTaskPage(
    panel ? computerReference(panel.taskId)?.deviceId || "local" : undefined,
  );
  const computerStatus = useComputerPageStatus("tasks", computerPage.pages);
  const authorizedComputers = useComputerWorkspace((state) => state.computers);
  const hub = computerTaskCatalog(localHub, "all");
  const version = computerPage.page;
  const creationComputer = useRef<string | undefined>(undefined);
  const inboxDraft = (item?: TaskInboxItem) => {
    const deviceId =
      computerReference(item?.id)?.deviceId || (!item ? creationComputer.current : undefined);
    return deviceId ? computerTaskDraft(deviceId, item) : localInboxDraft(item);
  };
  const [items, setItems] = useState(() => version.items);
  const [loaded, setLoaded] = useState(() => version.items.length > 0),
    [loadError, setLoadError] = useState("");
  const [item, setItem] = useState<TaskInboxItem>();
  const remoteComputer = computerReference(item?.id)?.deviceId;
  const remoteConnection = useComputerConnection(remoteComputer || "");
  const [panelLoading, setPanelLoading] = useState(!!panel);
  const [panelError, setPanelError] = useState("");
  const [panelRetry, setPanelRetry] = useState(0);
  const [draft, setDraft] = useState<TaskInboxDraft>(inboxDraft);
  useEffect(() => {
    const owner = computerReference(item?.id)?.deviceId;
    if (owner && !authorizedComputers.some((computer) => computer.id === owner)) setItem(undefined);
  }, [authorizedComputers, item?.id]);
  const [tab, setTab] = useState<DetailTab>("task"),
    [expanded, setExpanded] = useState(false);
  const [sources, setSources] = useState(false),
    [creating, setCreating] = useState(false);
  const [createStage, setCreateStage] = useState<InboxBoardStage>("ready");
  const [evidence, setEvidence] = useState("");
  const [view, setView] = useState<View>("all"),
    [project, setProject] = useState("");
  const [query, setQuery] = useState(""),
    [source, setSource] = useState("");
  const [selecting, setSelecting] = useState(false),
    [checked, setChecked] = useState<string[]>([]);
  const [prefs, setPrefs] = useState<Preferences>(preferences);
  const [filtersOpen, setFiltersOpen] = useState(false),
    [activityOpen, setActivityOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [moving, setMoving] = useState<TaskBoardMove>();
  const [automationSettings, setAutomationSettings] = useState<TaskAutomationSettings>();
  const [taskDefaults, setTaskDefaults] = useState<TaskDefaultsSettings>();
  const [queue, setQueue] = useState("");
  const queues = automationSettings?.columns;
  const selectedQueue = queues?.find((column) => column.id === queue);
  const queueList = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!queue || !prefs.sidebar) return;
    [...(queueList.current?.querySelectorAll<HTMLElement>("[data-queue-id]") || [])]
      .find((entry) => entry.dataset.queueId === queue)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [queue, prefs.sidebar, automationSettings]);
  const workflowOwner = ["local", "all"].includes(computerPage.scope)
    ? undefined
    : computerPage.scope;
  const queueMatches = (entry: TaskInboxItem, id: string) =>
    computerReference(entry.id)?.deviceId === workflowOwner && entry.automation?.columnId === id;
  useEffect(() => {
    if (
      queue &&
      automationSettings &&
      !automationSettings.columns.some((column) => column.id === queue)
    )
      setQueue("");
  }, [automationSettings, queue]);
  const [batchResults, setBatchResults] = useState<{ title: string; result: string }[]>();
  const [importingResources, setImportingResources] = useState(false);
  const request = useRef(0),
    active = useRef(0),
    pending = useRef(false),
    creationKey = useRef(uid());
  const itemRef = useRef(item);
  useEffect(
    () => () => {
      active.current++;
    },
    [],
  );
  itemRef.current = item;
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const load = async (fetch = true) => {
    const token = ++request.current;
    try {
      if (fetch) await computerPage.refresh();
      const next = computerTaskPageSnapshot(computerPage.scope);
      if (request.current !== token) return;
      setItems((previous) => {
        const byId = new Map(previous.map((entry) => [entry.id, entry]));
        // A failed refresh can leave an older page behind a successful move receipt.
        return next.items.map((entry) => {
          const current = byId.get(entry.id);
          return current && current.revision > entry.revision ? current : entry;
        });
      });
      setLoaded(true);
      setLoadError("");
      setChecked((ids) => ids.filter((id) => next.items.some((entry) => entry.id === id)));
      const opened = itemRef.current;
      if (opened && !pending.current) {
        const summary = next.items.find((entry) => entry.id === opened.id);
        if (
          !summary &&
          (computerPage.scope === "all" ||
            (computerReference(opened.id)?.deviceId || "local") === computerPage.scope)
        )
          setItem(undefined);
        else if (
          summary &&
          (summary.revision !== opened.revision ||
            summary.runId !== opened.runId ||
            summary.controlPending !== opened.controlPending ||
            summary.stage !== opened.stage ||
            summary.executionStatus !== opened.executionStatus ||
            summary.executionWaiting !== opened.executionWaiting ||
            summary.notesUpdatedAt !== opened.notesUpdatedAt ||
            summary.management?.workspace?.retainedCommit !==
              opened.management?.workspace?.retainedCommit ||
            summary.management?.checkpointError !== opened.management?.checkpointError ||
            summary.management?.notificationError !== opened.management?.notificationError)
        ) {
          const full = await taskInbox.get(opened.id);
          if (request.current === token && !pending.current)
            setItem((latest) =>
              latest?.id === full.id && latest.revision <= full.revision ? full : latest,
            );
        }
      }
    } catch (error) {
      if (request.current === token) {
        setLoadError(errorText(error));
        if (loadedRef.current) message(errorText(error), "error");
      }
    }
  };
  useEffect(() => {
    void load(false);
    return () => {
      request.current++;
    };
  }, [version]);
  useEffect(() => {
    if (panel) return;
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(prefs));
    } catch {
      /* Optional view preference. */
    }
  }, [prefs]);
  useEffect(() => {
    if (!panel && hub.inboxShowSources) {
      setSources(true);
      hub.update({ inboxShowSources: undefined });
    }
  }, [hub.inboxShowSources]);
  useEffect(() => {
    if (panel || !hub.inboxTargetId) return;
    const token = ++active.current;
    const id = hub.inboxTargetId;
    hub.update({ inboxTargetId: undefined });
    void taskInbox
      .get(id)
      .then((entry) => {
        if (active.current === token) return open(entry);
      })
      .catch((error) => {
        if (active.current === token) message(errorText(error), "error");
      });
  }, [hub.inboxTargetId]);
  useEffect(() => {
    if (!panel) return;
    const token = ++active.current;
    // Reopening the same task refreshes its details without replacing the conversation.
    const opened = itemRef.current;
    const sameTask = opened?.id === panel.taskId;
    setPanelLoading(!sameTask);
    setPanelError("");
    void taskInbox.get(panel.taskId).then(
      (full) => {
        if (active.current !== token) return;
        setItem((current) =>
          current?.id === full.id && current.revision > full.revision ? current : full,
        );
        setDraft(inboxDraft(full));
        setTab(taskDetailTab(full, panel.sessionId));
        setPanelLoading(false);
      },
      (error) => {
        if (active.current !== token) return;
        setPanelError(errorText(error));
        setPanelLoading(false);
      },
    );
    return () => {
      active.current++;
    };
  }, [panel?.taskId, panel?.sessionId, panel?.openRevision, panelRetry]);
  useEffect(() => {
    if (!item || (panel && (!panel.visible || busy))) return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        document.querySelector(
          '[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]',
        )
      )
        return;
      active.current++;
      if (panel) panel.onClose();
      else setItem(undefined);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [item?.id, panel?.visible, busy]);
  const updatePrefs = (patch: Partial<Preferences>) =>
    setPrefs((previous) => ({ ...previous, ...patch }));
  const change = <K extends keyof TaskInboxDraft>(key: K, value: TaskInboxDraft[K]) =>
    setDraft((previous) => ({ ...previous, [key]: value }));
  const projectName = (id: string) =>
    hub.workspaces.find((workspace) => workspace.id === id)?.name ||
    (id ? translate("原项目", "RoleRecords original project") : translate("独立任务", "Independent task"));
  const agentName = (id: string) =>
    hub.agents.find((agent) => agent.id === id)?.name ||
    translate("未选择执行器", "Task Inbox No executor selected");
  const open = async (next: TaskInboxItem) => {
    if (pending.current) return;
    if (isComputerSessionExecution(next)) {
      const source = computerReference(next.sessionId);
      if (source) openComputerSession(source.deviceId, source.id);
      else {
        leaveComputerSession();
        localHub.update({ activeSession: next.sessionId, page: "workbench" });
      }
      return;
    }
    const token = ++active.current;
    try {
      const full = await taskInbox.get(next.id);
      if (active.current !== token) return;
      setItem(full);
      setDraft(inboxDraft(full));
      setExpanded(false);
      setTab(taskDetailTab(full));
    } catch (error) {
      if (active.current === token) message(errorText(error), "error");
    }
  };
  const perform = async (name: string, action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(name);
    try {
      await action();
    } catch (error) {
      message(errorText(error), "error");
    } finally {
      pending.current = false;
      setBusy("");
      // Creation already applied its receipt. A failed list refresh still holds the pre-create page.
      if (name !== "create") await load(false);
    }
  };
  const replace = (updated: TaskInboxItem) => {
    setItems((previous) => {
      if (previous.some((entry) => entry.id === updated.id && entry.revision >= updated.revision))
        return previous;
      return [...previous.filter((entry) => entry.id !== updated.id), updated].sort(
        (a, b) => (a.order || 0) - (b.order || 0),
      );
    });
    setItem((previous) =>
      previous?.id === updated.id && previous.revision < updated.revision ? updated : previous,
    );
  };
  const create = (stage: InboxBoardStage = "ready") => {
    if (pending.current) return;
    active.current++;
    setItem(undefined);
    creationComputer.current =
      computerPage.scope === "all" || computerPage.scope === "local"
        ? undefined
        : computerPage.scope;
    const next = inboxDraft();
    if (taskDefaults?.agentId) {
      next.agentId = creationComputer.current
        ? computerObjectId(creationComputer.current, taskDefaults.agentId)
        : taskDefaults.agentId;
    }
    if (selectedQueue)
      next.automation = {
        ...defaultTaskAutomation(taskDefaults, creationComputer.current),
        ...next.automation,
        columnId: selectedQueue.id,
      };
    setDraft(next);
    setCreateStage(stage);
    setEvidence("");
    creationKey.current = uid();
    setCreating(true);
  };
  const remove = async (entries: TaskInboxItem[]) => {
    entries = entries.filter((entry) => !isComputerSessionExecution(entry));
    if (!entries.length || pending.current) return;
    await perform("delete", async () => {
      const removed: string[] = [];
      const results: { title: string; result: string }[] = [];
      for (const entry of entries) {
        try {
          await taskInbox.remove([entry]);
          removed.push(entry.id);
          results.push({
            title: entry.title,
            result: translate(
              "已删除任务，正式成果保留",
              "Task deleted. Published deliverables were kept.",
            ),
          });
        } catch (error) {
          results.push({ title: entry.title, result: errorText(error) });
        }
      }
      if (itemRef.current && removed.includes(itemRef.current.id)) setItem(undefined);
      setChecked((previous) => previous.filter((id) => !removed.includes(id)));
      if (removed.length === entries.length)
        message(
          translate("已永久删除 {0} 项任务。", "Permanently deleted {0} tasks.", removed.length),
          "success",
        );
      else if (panel) message(results[0].result, "error");
      else setBatchResults(results);
    });
  };

  const manage = (entry: TaskInboxItem, action: TaskInboxAction["action"], note?: string) =>
    void perform(action, async () => {
      const updated = await taskInbox.action(entry, { action, note });
      replace(updated);
      const opened = itemRef.current;
      if (opened?.id !== updated.id || opened.revision > updated.revision) return;
      // The board can move a different card while a draft is open. A queue
      // change only persists the column, leaving text and role edits untouched.
      if (action === "queue")
        setDraft((current) => ({
          ...current,
          automation: {
            ...(current.automation ?? updated.automation ?? defaultTaskAutomation()),
            columnId: updated.automation?.columnId,
          },
        }));
      else setDraft(inboxDraft(updated));
    });
  const batch = async (action: "start" | "archive" | "unarchive" | "release") => {
    const entries = items.filter((entry) => checked.includes(entry.id));
    const names = {
      start: translate("开始执行", "Start"),
      archive: translate("归档", "Archive"),
      unarchive: translate("恢复", "Archived Sessions"),
      release: translate("释放工作区", "Release workspace"),
    };
    const preview = entries.map((entry) => {
      let reason = isComputerSessionExecution(entry)
        ? translate("请在原会话处理", "Task Inbox Tasks in progress")
        : "";
      if (entry.controlPending) reason = translate("等待停止回执", "Waiting for stop confirmation");
      if (
        ["archive", "release"].includes(action) &&
        taskInboxStage(entry) === "running" &&
        !entry.recordedStage
      )
        reason = translate("执行仍在进行，请先停止", "Task is still running, please stop first");
      if (action === "archive" && entry.management?.archivedAt)
        reason = translate("已经归档", "Archived");
      if (action === "unarchive" && !entry.management?.archivedAt)
        reason = translate("任务未归档", "Unarchived Tasks");
      if (action === "release" && !entry.management?.workspace)
        reason = translate("没有独立工作区", "No independent workspace");
      if (action === "release" && entry.management?.workspace?.custom)
        reason = translate(
          "用户指定目录由用户管理，保留原目录",
          "User-specified directories are managed by the user, retaining the original directory.",
        );
      if (action === "start" && !reason)
        reason =
          taskInboxMissing(entry, translate) ||
          (action === "start" ? taskInboxExecutionUnavailable(entry, hub) : "");
      if (action === "release" && entry.management?.workspace?.status === "released")
        reason = translate("现场已经释放", "Space has been released on-site");
      if (action === "release" && taskInboxStage(entry) !== "done" && !entry.management?.archivedAt)
        reason = translate(
          "请先验收或归档，以便保存成果后释放",
          "Please first approve or archive to save the deliverable after release.",
        );
      if (action === "start" && (entry.management?.archivedAt || taskInboxStage(entry) !== "ready"))
        reason = translate(
          "需要处于未归档的待执行阶段",
          "Must be in the unarchived pending execution stage.",
        );
      return { entry, reason };
    });
    const eligible = preview.filter((value) => !value.reason);
    const skipped = preview
      .filter((value) => value.reason)
      .map(({ entry, reason }) => `${entry.title}：${reason}`)
      .join("\n");
    if (
      !(await confirmAction(
        translate(
          "{0}：可处理 {1} 项，跳过 {2} 项。{3}{4}",
          "{0}: {1} tasks eligible, {2} skipped.{3}{4}",
          names[action],
          eligible.length,
          preview.length - eligible.length,
          action === "unarchive"
            ? translate("恢复后按全局自动调度处理。", "Resuming, handled by global auto-dispatch.")
            : action === "release"
              ? translate(
                  "将先保存成果并检查工作区归属、修改和活动进程，无法安全释放的任务会保留现场。",
                  "The results will first be preserved and the process of attribution, modification and operation of the work area checked. Tasks that cannot be safely released will remain on site.",
                )
              : "",
          skipped ? translate("\n\n跳过事项：\n{0}", "\n\nSkipped items:\n{0}", skipped) : "",
        ),
        {
          title: translate("批量操作预检", "Pre-check for batch operations"),
          confirmText: names[action],
        },
      ))
    )
      return;
    await perform("batch", async () => {
      const results: { title: string; result: string }[] = [];
      for (const { entry, reason } of preview) {
        if (reason) {
          results.push({ title: entry.title, result: translate("跳过：{0}", "Skip: {0}", reason) });
          continue;
        }
        try {
          const full = await taskInbox.get(entry.id);
          // Keep the preflight revision so a concurrent edit is reported per task.
          full.revision = entry.revision;
          const updated =
            action === "start"
              ? await taskInbox.start(full, inboxDraft(full))
              : await taskInbox.action(full, { action });
          replace(updated);
          results.push({ title: entry.title, result: translate("已完成", "Done") });
        } catch (reason) {
          results.push({ title: entry.title, result: errorText(reason) });
        }
      }
      setBatchResults(results);
      setChecked([]);
    });
  };
  const move = (entry: TaskInboxItem, stage: InboxBoardStage, beforeId?: string) => {
    if (isComputerSessionExecution(entry)) return;
    const current = taskInboxStage(entry);
    void perform("move", async () => {
      setMoving({ id: entry.id, stage, beforeId });
      try {
        let task = entry;
        if (
          (current === "clarify" && stage === "ready") ||
          ((current === "clarify" || current === "ready") && stage === "running")
        ) {
          task = await taskInbox.get(entry.id);
          const missing = taskInboxMissing(task, translate);
          const unavailable = stage === "running" ? taskInboxExecutionUnavailable(task, hub) : "";
          if (missing || unavailable) {
            setItem(task);
            setDraft(inboxDraft(task));
            setExpanded(false);
            setTab("task");
            message(missing || unavailable, "info");
            return;
          }
        }
        replace(await taskInbox.move(task, stage, beforeId));
      } finally {
        setMoving(undefined);
      }
    });
  };
  const saveDraft = () =>
    void perform("save", async () => {
      if (!item) return;
      const saved = await taskInbox.update(item, "edit", draft);
      replace(saved);
      setDraft(inboxDraft(saved));
      message(translate("任务已保存。", "Task saved."), "success");
    });
  const confirmReady = () =>
    void perform("ready", async () => {
      if (!item) return;
      const ready = await taskInbox.update(item, "ready", draft);
      replace(ready);
      setDraft(inboxDraft(ready));
      message(
        translate(
          "已确认，任务进入待执行。",
          "Confirmed, task enters the pending execution stage.",
        ),
        "success",
      );
    });
  const start = () =>
    void perform("start", async () => {
      if (!item) return;
      if (taskInboxMissing({ ...item, ...draft }, translate))
        throw new Error(taskInboxMissing({ ...item, ...draft }, translate));
      let target = item;
      if (item.state === "pending") {
        target = await taskInbox.update(item, "ready", draft);
        replace(target);
        setDraft(inboxDraft(target));
      }
      const started = await taskInbox.start(target, draft);
      replace(started);
      setTab("session");
    });
  const linkSession = async (sessionId: string) => {
    if (!item || pending.current)
      throw Error(
        translate(
          "任务正在更新，请稍后再关联。",
          "The task is currently being updated, please wait before associating.",
        ),
      );
    pending.current = true;
    setBusy("link-session");
    try {
      let target = item;
      let edited = JSON.stringify(draft) !== JSON.stringify(inboxDraft(item)) ? draft : undefined;
      if (
        edited &&
        remoteComputer &&
        !remoteConnection?.snapshot.capabilities?.includes("task_global_automation_v1")
      ) {
        // Earlier hosts only accept the session ID in a link request.
        target = await taskInbox.update(item, "edit", {
          ...edited,
          automation: { ...defaultTaskAutomation(), ...edited.automation, enabled: false },
        });
        replace(target);
        setDraft(inboxDraft(target));
        edited = undefined;
      }
      const linked = await taskInbox.action(target, {
        action: "link-session",
        note: sessionId,
        draft: edited,
      });
      replace(linked);
      setDraft(inboxDraft(linked));
      setTab("session");
      message(
        translate(
          "已关联原会话，可直接在这里继续跟进。",
          "Linked to the original session, you can continue follow-up here.",
        ),
        "success",
      );
    } finally {
      pending.current = false;
      setBusy("");
      await load(false);
    }
  };
  const createTask = () =>
    void perform("create", async () => {
      if (!draft.title.trim()) throw new Error(translate("请填写任务名称", "Enter task name"));
      if (["ready", "running"].includes(createStage)) {
        const missing = taskInboxMissing(
          {
            ...draft,
            projectRequired: false,
            requiredParameters: [],
          },
          translate,
        );
        if (missing) throw new Error(missing);
      }
      if (["review", "done"].includes(createStage) && !evidence.trim())
        throw new Error(translate("请填写交付依据", "Please fill out the basis for delivery."));
      const client = computerTaskClient(creationComputer.current);
      // A rejected start leaves a saved task. Retries must edit it, not resubmit the creation key.
      const created =
        createStage === "running"
          ? await client.submit(draft, false, creationKey.current)
          : await client.create(draft, createStage, creationKey.current, evidence);
      const saved = inboxDraft(created);
      replace(created);
      setCreating(false);
      setItem(created);
      setDraft(saved);
      setTab(taskDetailTab(created));
      if (createStage === "running" && created.state !== "started") {
        const started = await client.start(created, saved);
        replace(started);
        setTab(taskDetailTab(started));
      }
      message(translate("任务已创建。", "Task created."), "success");
    });
  const projects = [
    ...new Set(
      items
        .filter(
          (entry) => entry.executionLinked && entry.sessionId && entry.runId && entry.workspaceId,
        )
        .flatMap(taskInboxWorkspaceIds),
    ),
  ];
  const matchesView = (entry: TaskInboxItem, scope: View) =>
    scope === "archived"
      ? !!entry.management?.archivedAt
      : !entry.management?.archivedAt &&
        (scope === "all" ||
          (scope === "attention" ? isAttention(entry) : taskInboxStage(entry) === scope));
  const visible = items
    .filter(
      (entry) =>
        matchesView(entry, view) &&
        (!queue || queueMatches(entry, queue)) &&
        (!project || taskInboxWorkspaceIds(entry).includes(project)) &&
        (!source || entry.source.kind === source) &&
        (!query ||
          `${entry.title} ${entry.instruction} ${entry.source.name}`
            .toLowerCase()
            .includes(query.toLowerCase())),
    )
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  const visibleStages = prefs.order.filter((stage) => !prefs.hidden.includes(stage));
  const remoteSession = computerReference(item?.sessionId);
  const session = item?.sessionId
    ? hub.sessions.find((entry) => entry.id === item.sessionId)
    : undefined;
  const executionAvailable = item?.executionLinked && (session || remoteSession);
  const executionIsMainSession = !!panel && !!item?.sessionId && panel.sessionId === item.sessionId;
  const editable =
    !!item && item.state === "pending" && !item.recordedStage && !item.management?.archivedAt;
  const canLinkSession = editable && !item.sessionId && !item.runId;
  const creationQueue = queues?.find((column) => column.id === draft.automation?.columnId);
  const taskQueues = remoteComputer === workflowOwner ? queues : undefined;
  const taskQueueId = item?.automation?.columnId;
  const taskQueue = taskQueues?.find((column) => column.id === taskQueueId);
  const taskSettings = item && !item.management?.archivedAt && (
    <TaskSettingSection
      key={`settings:${item.id}`}
      label={translate("任务配置", "Task Configuration")}
    >
      <TaskRoleFields
        draft={draft}
        item={item}
        disabled={!!busy}
        onChange={change}
        saving={busy === "policy"}
        onSave={
          editable
            ? undefined
            : () =>
                void perform("policy", async () => {
                  const updated = await taskInbox.update(item, "policy", draft);
                  replace(updated);
                  setDraft(inboxDraft(updated));
                })
        }
      />
    </TaskSettingSection>
  );
  const itemStage = item && taskInboxStage(item);
  const canContinue =
    item &&
    !editable &&
    itemStage === "ready" &&
    item.executionLinked &&
    !item.management?.archivedAt;
  const executionUnavailable = item
    ? taskInboxExecutionUnavailable({ ...item, ...draft }, hub)
    : "";
  const editExecutionHint =
    item && editable
      ? (importingResources &&
          translate(
            "正在添加附件，请完成后保存或执行。",
            "Adding attachments, please complete and save or run after.",
          )) ||
        taskInboxMissing({ ...item, ...draft }, translate)
      : "";
  const executionHint = editExecutionHint || executionUnavailable;
  const createMissing = !draft.title.trim()
    ? translate("请填写任务名称", "Enter task name")
    : createStage === "clarify"
      ? ""
      : createStage === "review" || createStage === "done"
        ? !evidence.trim()
          ? translate("请填写交付依据", "Please fill out the basis for delivery.")
          : ""
        : taskInboxMissing(
            { ...draft, projectRequired: false, requiredParameters: [] },
            translate,
          ) || (createStage === "running" ? taskInboxExecutionUnavailable(draft, hub) : "");
  const chooseView = (next: View, projectId = "", queueId = "") => {
    setView(next);
    setProject(projectId);
    setQueue(queueId);
    setItem(undefined);
    setChecked([]);
  };
  const views: { id: View; icon: typeof Inbox }[] = [
    { id: "all", icon: Inbox },
    { id: "attention", icon: ListTodo },
    { id: "running", icon: Activity },
    { id: "review", icon: Check },
    { id: "done", icon: Check },
    { id: "archived", icon: Archive },
  ];
  const detail = item && (
    <section
      className={`inbox-task-detail${expanded ? " expanded" : ""}${tab === "session" ? " session-view" : ""}`}
      aria-label={translate("任务详情", "Task Details")}
      style={{ "--inbox-detail-width": `${prefs.detailWidth}px` } as CSSProperties}
    >
      {!panel && !expanded && (
        <ResizeHandle
          label={translate("调整任务详情宽度", "Adjust task details width")}
          value={prefs.detailWidth}
          min={445}
          max={Math.max(445, Math.min(1400, window.innerWidth - 80))}
          reverse
          onChange={(detailWidth) => updatePrefs({ detailWidth })}
        />
      )}
      <header className="inbox-task-detail-header">
        <div className="inbox-detail-topline">
          <span>
            {taskInboxWorkspaceIds(item).map(projectName).join("、") || projectName("")} ·{" "}
            {panel ? taskInboxStatus(item, translate) : inboxStageName(item)}
            {taskQueue && <> · {taskQueue.name}</>}
          </span>
          <div>
            {panel ? (
              <Button
                className="secondary inbox-open-management"
                onClick={() => localHub.update({ page: "inbox", inboxTargetId: item.id })}
              >
                {translate("前往任务管理", "Go to task management")}
                <ArrowUpRight size={14} aria-hidden="true" />
              </Button>
            ) : (
              <Button
                className="icon-button"
                aria-label={
                  expanded
                    ? translate("收起任务详情", "Collapse task details")
                    : translate("展开任务详情", "Expand task details")
                }
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </Button>
            )}
            <Menu
              label={translate("任务更多操作", "More task actions")}
              items={[
                ...(taskQueues && !item.management?.archivedAt && !isComputerSessionExecution(item)
                  ? taskQueueMenuItems(
                      taskQueues,
                      taskQueueId,
                      (columnId) => manage(item, "queue", columnId || ""),
                      !!busy,
                    )
                  : []),
                ...(item.management?.workspaceCleanupRequested
                  ? [
                      {
                        label: translate("取消空间清理", "Cancel space cleanup"),
                        disabled: !!busy,
                        onSelect: () => manage(item, "cancel-cleanup"),
                      },
                    ]
                  : []),
                {
                  label: item.management?.archivedAt
                    ? translate("恢复归档任务", "Restore archived task")
                    : translate("归档任务", "Archive Task"),
                  disabled: !!busy || (taskInboxStage(item) === "running" && !item.recordedStage),
                  onSelect: () =>
                    manage(item, item.management?.archivedAt ? "unarchive" : "archive"),
                },
                {
                  label: translate("恢复工作区", "Reclaim Workspace"),
                  disabled: !!busy || item.management?.workspace?.status !== "released",
                  onSelect: () => manage(item, "restore-workspace"),
                },
                {
                  label: translate("释放工作区", "Release workspace"),
                  disabled:
                    !!busy ||
                    !item.management?.workspace ||
                    item.management.workspace.custom ||
                    item.management.workspace.status === "released" ||
                    taskInboxStage(item) === "running",
                  onSelect: () => {
                    void confirmAction(
                      translate(
                        "释放前会保存成果并核对活动进程、忽略文件和归属；检查失败时保留现场。",
                        "Prior to release, the results are saved and the process of activity is checked, documents are ignored and belongings are checked; the site is kept in case of failure.",
                      ),
                      {
                        title: translate("释放任务工作区", "Release task workspace"),
                        confirmText: translate("检查并释放", "Check and Release"),
                      },
                    ).then((confirmed) => {
                      if (confirmed) manage(item, "release");
                    });
                  },
                },
                {
                  label: translate("永久删除任务", "Permanently delete task"),
                  danger: true,
                  disabled: !!busy,
                  onSelect: () => void remove([item]),
                },
              ]}
            />
            <Button
              className="icon-button"
              aria-label={translate("关闭任务详情", "Close task details")}
              disabled={!!busy}
              onClick={() => {
                active.current++;
                if (panel) panel.onClose();
                else setItem(undefined);
              }}
            >
              <X size={17} />
            </Button>
          </div>
        </div>
        <h2>{item.title}</h2>
        {remoteComputer && (
          <span className="computer-task-source">
            {translate("在 ", "In ")}
            {computerName(remoteComputer)}
            {translate(" 执行", " Execute")}
          </span>
        )}
      </header>
      <div
        className="inbox-detail-tabs"
        role="group"
        aria-label={translate("任务详情内容", "Task details content")}
      >
        {(
          [
            ["task", translate("任务", "Task")],
            ["session", translate("执行会话", "Computer Schedule Run Details")],
            ["resources", translate("关联资源", "Associated resources")],
            ["source", translate("任务记录", "Task record")],
          ] as const
        ).map(([id, label]) => (
          <Button
            key={id}
            className={tab === id ? "active" : ""}
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="inbox-task-detail-body">
        {tab === "task" && (
          <div className={editable ? "inbox-detail-editor" : "inbox-detail-document"}>
            {(canLinkSession || (item.sessionId && item.executionLinked)) && (
              <section
                className="inbox-session-binding"
                aria-label={translate("执行会话关联", "Associate session with task")}
              >
                <MessageSquare size={17} aria-hidden="true" />
                <div>
                  <strong>
                    {item.sessionId
                      ? session?.name ||
                        translate("已关联执行会话", "Associated with Executing Session")
                      : translate("执行会话", "Computer Schedule Run Details")}
                  </strong>
                  <p>
                    {item.sessionId
                      ? translate(
                          "在原会话中查看进展、补充要求并继续跟进。",
                          "View progress, add requirements, and continue follow-up in the original session.",
                        )
                      : translate(
                          "已有会话在跟进此任务，可直接关联。",
                          "There are ongoing sessions following this task, which can be directly associated.",
                        )}
                  </p>
                </div>
                {canLinkSession ? (
                  <TaskSessionLink
                    key={item.id}
                    item={item}
                    tasks={items}
                    disabled={!!busy || importingResources}
                    onLink={linkSession}
                  />
                ) : (
                  <Button
                    type="button"
                    className="secondary"
                    onClick={() => (executionIsMainSession ? panel.onClose() : setTab("session"))}
                  >
                    {translate("查看会话", "View session")}
                  </Button>
                )}
              </section>
            )}
            {editable ? (
              <div className="inbox-editor-fields">
                <TaskInboxFields
                  key={item.id}
                  draft={draft}
                  computerId={remoteComputer}
                  remoteDefaultPermissionMode={
                    remoteComputer === computerPage.scope
                      ? automationSettings?.defaultPermissionMode
                      : undefined
                  }
                  taskDefaults={
                    remoteComputer
                      ? remoteComputer === computerPage.scope
                        ? taskDefaults
                        : undefined
                      : taskDefaults
                  }
                  item={item}
                  disabled={!!busy}
                  onChange={change}
                  onImportingChange={setImportingResources}
                />
                {item.clarificationNote && itemStage === "clarify" && (
                  <p className="inbox-clarification-note">
                    {translate("待澄清：", "To Clarify:")}
                    {item.clarificationNote}
                  </p>
                )}
                {taskSettings}
              </div>
            ) : (
              <>
                <h3>{translate("任务目标", "Task Goals")}</h3>
                <MessageMarkdown text={item.instruction} />
                {item.note && (
                  <>
                    <h3>{translate("补充要求", "Additional requirements")}</h3>
                    <MessageMarkdown text={taskInboxNoteText(item.note)} />
                  </>
                )}
                {!!item.attachments?.length && (
                  <>
                    <h3>{translate("任务附件", "Task Attachments")}</h3>
                    {remoteComputer ? (
                      <ComposerAttachmentList attachments={item.attachments} />
                    ) : (
                      <ComposerAttachments
                        attachments={item.attachments}
                        importing={false}
                        disabled
                        onRemove={() => {}}
                      />
                    )}
                  </>
                )}
                <div className="inbox-task-facts">
                  <span>{translate("项目", "Project")}</span>
                  <span>
                    {taskInboxWorkspaceIds(item).map(projectName).join("、") || projectName("")}
                  </span>
                  <span>{translate("执行器", "Agent")}</span>
                  <span>{agentName(item.agentId)}</span>
                  <span>{translate("当前状态", "Current Status")}</span>
                  <span>{inboxStageName(item)}</span>
                </div>
                {!canContinue && executionUnavailable && itemStage === "ready" && (
                  <p className="inbox-muted" role="status">
                    {executionUnavailable}
                  </p>
                )}
              </>
            )}
            {item.recordedStage && (
              <TaskInboxRecordedDelivery
                key={item.id}
                item={item}
                busy={busy}
                onRecord={(note) =>
                  void perform("record-review", async () => {
                    replace(await taskInbox.action(item, { action: "record-review", note }));
                    message(
                      translate(
                        "交付已登记，等待确认。",
                        "Delivery has been registered, awaiting confirmation.",
                      ),
                      "success",
                    );
                  })
                }
                onAccept={() =>
                  void perform("accept", async () => {
                    replace(await taskInbox.review(item, "approve"));
                    message(translate("任务已确认完成。", "Task completion confirmed."), "success");
                  })
                }
              />
            )}
            {!editable && taskSettings}
          </div>
        )}
        {panel && tab === "session" && executionIsMainSession && (
          <Empty
            size="compact"
            image={<ListTodo />}
            title={translate("执行会话已在左侧打开", "Session is already open on the left")}
          >
            <Button className="secondary" onClick={panel.onClose}>
              {translate("返回执行会话", "Return to session")}
            </Button>
          </Empty>
        )}
        {executionAvailable &&
          !executionIsMainSession &&
          (!panel || (panel.visible && tab === "session")) && (
            <div
              className="inbox-task-conversation"
              hidden={tab !== "session"}
              inert={tab !== "session"}
            >
              {remoteSession ? (
                <ComputerConversation
                  key={item.sessionId}
                  target={{ deviceId: remoteSession.deviceId, sessionId: remoteSession.id }}
                  embedded
                  inert={tab !== "session"}
                />
              ) : (
                <Conversation
                  key={item.sessionId}
                  sessionId={item.sessionId}
                  hidden={tab !== "session"}
                  embedded
                />
              )}
            </div>
          )}
        {tab === "session" && !executionAvailable && !executionIsMainSession && (
          <Empty
            size="compact"
            image={<Inbox />}
            title={
              item.sessionId
                ? translate("关联会话暂不可用", "Session association is not available")
                : translate("任务尚无执行会话", "No active session for task")
            }
            description={
              item.sessionId
                ? translate(
                    "任务记录仍然保留，可刷新后重试。",
                    "Task records are retained and can be refreshed to retry.",
                  )
                : item.recordedStage
                  ? translate(
                      "可以在任务详情查看登记依据。",
                      "You can view the registration basis in the task details.",
                    )
                  : translate(
                      "可关联已有会话直接跟进，也可确认任务说明后开始执行。",
                      "Direct follow-up to existing sessions may also be obtained from confirmation of mission statement implementation.",
                    )
            }
          >
            {canLinkSession && (
              <TaskSessionLink
                key={item.id}
                item={item}
                tasks={items}
                disabled={!!busy || importingResources}
                onLink={linkSession}
              />
            )}
            <Button className="secondary" onClick={() => void load()}>
              {translate("刷新任务", "Refresh Tasks")}
            </Button>
          </Empty>
        )}
        {tab === "source" && (
          <TaskInboxTimeline
            key={item.id}
            item={item}
            disabled={!!busy}
            onOpenExecution={
              item.sessionId
                ? () => (executionIsMainSession ? panel.onClose() : setTab("session"))
                : undefined
            }
          />
        )}
        {tab === "resources" && (
          <TaskInboxResources key={item.id} item={item} disabled={!!busy} onChange={replace} />
        )}
      </div>
      {tab === "task" && (editable || canContinue) && (
        <footer className="inbox-editor-footer">
          <div className="inbox-editor-actions">
            {editable && (
              <Button
                className="secondary"
                disabled={!!busy || importingResources || !draft.title.trim()}
                loading={busy === "save"}
                onClick={saveDraft}
              >
                {translate("保存任务", "Save task")}
              </Button>
            )}
            {editable && itemStage === "clarify" && (
              <Button
                className="secondary"
                disabled={!!busy || !!editExecutionHint}
                loading={busy === "ready"}
                onClick={confirmReady}
              >
                {translate("确认待执行", "Confirm to execute")}
              </Button>
            )}
            <Button
              className="primary"
              aria-describedby={executionHint ? "inbox-execution-hint" : undefined}
              disabled={!!busy || !!executionHint}
              loading={busy === "start"}
              onClick={start}
            >
              {editable
                ? itemStage === "clarify"
                  ? translate("确认并执行", "Confirm and Execute")
                  : translate("开始执行", "Start")
                : translate("继续执行", "SkydiveHistory continue execution")}
            </Button>
          </div>
          {executionHint && (
            <p className="inbox-muted" id="inbox-execution-hint" role="status">
              {executionHint}
            </p>
          )}
        </footer>
      )}
    </section>
  );

  if (panel)
    return (
      <ConversationSessionScope value={item?.sessionId}>
        <div className="task-inbox-page task-board-page task-inbox-panel">
          {panelLoading ? (
            <div className="inbox-board-loading" role="status">
              {translate("正在读取任务详情…", "Reading task details…")}
            </div>
          ) : panelError ? (
            <ErrorState
              title={translate("无法读取任务详情", "Could not load task details")}
              error={panelError}
            >
              <Button className="secondary" onClick={() => setPanelRetry((value) => value + 1)}>
                {translate("重试", "Try again")}
              </Button>
            </ErrorState>
          ) : item ? (
            detail
          ) : (
            <Empty
              size="compact"
              image={<ListTodo />}
              title={translate("任务已移除", "Task Removed")}
              description={translate(
                "可以继续在会话中查看原有执行记录。",
                "Can continue to view the original execution records in the session.",
              )}
            />
          )}
          {loadError && !panelError && (
            <p className="inbox-panel-refresh-error" role="status">
              {translate("状态刷新失败：", "Failed to refresh status:")}
              {loadError}
            </p>
          )}
        </div>
      </ConversationSessionScope>
    );
  return (
    <ConversationSessionScope value={item?.sessionId}>
      {batchResults && (
        <Modal
          title={translate("批量操作结果", "Batch operation results")}
          onClose={() => setBatchResults(undefined)}
        >
          <div className="inbox-batch-results">
            {batchResults.map((entry, index) => (
              <div key={index}>
                <strong>{entry.title}</strong>
                <span>{entry.result}</span>
              </div>
            ))}
          </div>
        </Modal>
      )}
      <div
        className={`task-inbox-page task-board-page${prefs.sidebar ? "" : " sidebar-collapsed"}`}
        style={{ "--inbox-sidebar-width": `${prefs.sidebarWidth}px` } as CSSProperties}
      >
        <aside
          className="inbox-management-sidebar"
          aria-label={translate("任务管理导航", "Task navigation")}
          aria-hidden={!prefs.sidebar}
        >
          <div className="inbox-sidebar-content" inert={!prefs.sidebar}>
            <div className="inbox-sidebar-title">
              <span>{translate("任务", "Task")}</span>
              <Button
                className="icon-button"
                aria-label={translate("收起任务导航", "Collapse task navigation")}
                onClick={() => updatePrefs({ sidebar: false })}
              >
                <PanelLeft size={16} />
              </Button>
            </div>
            <div className="inbox-sidebar-scroll">
              <Button
                className="secondary inbox-sidebar-new"
                disabled={!!busy}
                onClick={() => create()}
              >
                <Plus size={15} />
                {translate("新建任务", "New task")}
              </Button>
              <div className="inbox-sidebar-label">{translate("任务视图", "Task View")}</div>
              <nav aria-label={translate("任务视图", "Task View")}>
                {views.map(({ id, icon: Icon }) => (
                  <Button
                    key={id}
                    className={`inbox-sidebar-view${view === id && !project && !queue ? " active" : ""}`}
                    onClick={() => chooseView(id)}
                    aria-current={view === id && !project && !queue ? "page" : undefined}
                  >
                    <Icon size={15} />
                    <span>{viewNames[id]}</span>
                    <small>{items.filter((entry) => matchesView(entry, id)).length}</small>
                  </Button>
                ))}
              </nav>
              {!!automationSettings?.columns.length && (
                <div className="inbox-queue-groups">
                  <div className="inbox-sidebar-label">
                    {computerPage.scope === "all"
                      ? translate("本机任务队列", "Local task queue")
                      : translate("任务队列", "Task Queue")}
                  </div>
                  <nav aria-label={translate("任务队列", "Task Queue")} ref={queueList}>
                    {automationSettings.columns.map((column) => (
                      <Button
                        key={column.id}
                        data-queue-id={column.id}
                        className={`inbox-sidebar-view${queue === column.id ? " active" : ""}`}
                        aria-label={translate("查看队列：{0}", "In queue: {0}", column.name)}
                        aria-current={queue === column.id ? "page" : undefined}
                        onClick={() => chooseView("all", "", column.id)}
                      >
                        <ListTodo size={15} aria-hidden="true" />
                        <span>{column.name}</span>
                        <small>
                          {
                            items.filter(
                              (entry) =>
                                !entry.management?.archivedAt && queueMatches(entry, column.id),
                            ).length
                          }
                        </small>
                      </Button>
                    ))}
                  </nav>
                </div>
              )}
              {!!projects.length && (
                <div className="inbox-project-groups">
                  <div className="inbox-sidebar-label">
                    {translate("项目任务", "Project Tasks")}
                  </div>
                  {projects.map((id) => {
                    const entries = items.filter(
                      (entry) =>
                        taskInboxWorkspaceIds(entry).includes(id) &&
                        entry.executionLinked &&
                        entry.sessionId &&
                        entry.runId,
                    );
                    const folded = collapsed.includes(id);
                    return (
                      <section key={id} className="inbox-project-group">
                        <div className="inbox-project-heading">
                          <Button
                            className="icon-button"
                            aria-label={translate(
                              "{0}项目任务：{1}",
                              "Project tasks: {0} for {1}",
                              folded ? translate("展开", "Expand") : translate("收起", "Collapse"),
                              projectName(id),
                            )}
                            onClick={() =>
                              setCollapsed((previous) =>
                                folded
                                  ? previous.filter((value) => value !== id)
                                  : [...previous, id],
                              )
                            }
                          >
                            {folded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                          </Button>
                          <Button
                            className={project === id ? "active" : ""}
                            aria-label={translate(
                              "筛选项目：{0}",
                              "Filter projects: {0}",
                              projectName(id),
                            )}
                            onClick={() => chooseView("all", id)}
                          >
                            <Folder size={14} />
                            <span>{projectName(id)}</span>
                            <small>{entries.length}</small>
                          </Button>
                        </div>
                        {!folded && (
                          <div className="inbox-project-task-list">
                            {entries.map((entry) => (
                              <Button
                                key={entry.id}
                                className={item?.id === entry.id ? "active" : ""}
                                onClick={() => void open(entry)}
                                aria-label={translate(
                                  "查看项目任务：{0}",
                                  "View project tasks: {0}",
                                  entry.title,
                                )}
                              >
                                <span
                                  className={`inbox-project-task-dot ${taskInboxStage(entry)}`}
                                />
                                <span>{entry.title}</span>
                              </Button>
                            ))}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}
            </div>
            <footer className="inbox-sidebar-bottom">
              <Button
                onClick={() => {
                  if (computerPage.scope !== "local" && computerPage.scope !== "all") {
                    localHub.notify(
                      translate(
                        "接入配置由执行电脑管理，请在该电脑的设置中查看。",
                        "Access configuration is managed by an executive computer, which can be viewed in the settings of the computer.",
                      ),
                    );
                    return;
                  }
                  setSources(true);
                }}
              >
                <Cable size={16} aria-hidden="true" />
                <span>{translate("接入与测试", "Integration & testing")}</span>
                <ChevronRight size={14} aria-hidden="true" />
              </Button>
            </footer>
            <ResizeHandle
              label={translate("调整任务导航宽度", "Adjust width of task navigation")}
              value={prefs.sidebarWidth}
              min={180}
              max={420}
              onChange={(sidebarWidth) => updatePrefs({ sidebarWidth })}
              onCollapse={() => updatePrefs({ sidebar: false })}
            />
          </div>
        </aside>
        <main className="inbox-workbench-main">
          <header className="inbox-workbench-header">
            {!prefs.sidebar && (
              <Button
                className="icon-button"
                aria-label={translate("展开任务导航", "Expand task navigation")}
                onClick={() => updatePrefs({ sidebar: true })}
              >
                <PanelLeft size={17} />
              </Button>
            )}
            <ComputerScopePicker section="tasks" />
            {project && <span className="inbox-header-scope">{projectName(project)}</span>}
            {selectedQueue && <span className="inbox-header-scope">{selectedQueue.name}</span>}
            <span className="inbox-header-spacer" />
            <TaskAutomationToolbar
              deviceId={
                ["local", "all"].includes(computerPage.scope) ? undefined : computerPage.scope
              }
              version={version}
              onSettings={setAutomationSettings}
              onDefaults={setTaskDefaults}
              onQueueCreated={(id) => {
                updatePrefs({ sidebar: true });
                chooseView("all", "", id);
              }}
              onToggleBatch={() => {
                setSelecting((active) => !active);
                setChecked([]);
              }}
            />
            <Popover
              label={translate("任务筛选", "Task Filters")}
              className="inbox-filter-menu"
              open={filtersOpen}
              onOpenChange={setFiltersOpen}
              side="bottom"
              align="end"
              trigger={
                <Button
                  className={`inbox-header-button${query || source || project || queue ? " active" : ""}`}
                  aria-label={translate("任务筛选", "Task Filters")}
                >
                  <Filter size={15} />
                  <span>{translate("筛选", "Filter")}</span>
                </Button>
              }
            >
              <div className="inbox-filter-popover">
                <SearchInput
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label={translate("搜索任务", "StorageSettings search tasks")}
                  placeholder={translate("搜索任务…", "Search Tasks…")}
                />
                <Select
                  label={translate("筛选来源", "Filter Sources")}
                  value={source}
                  onValueChange={setSource}
                  options={[
                    { value: "", label: translate("全部来源", "All Sources") },
                    ...(
                      [
                        "manual",
                        "schedule",
                        "channel",
                        "mcp",
                        "agent",
                        "webhook",
                        "plugin",
                      ] as const
                    ).map((kind) => ({ value: kind, label: taskSourceLabel(kind, translate) })),
                  ]}
                />
                <Select
                  label={translate("筛选项目", "Filter Projects")}
                  value={project}
                  onValueChange={setProject}
                  options={[
                    { value: "", label: translate("全部项目", "MemorySettings all projects") },
                    ...hub.workspaces
                      .filter((workspace) =>
                        items.some((entry) => taskInboxWorkspaceIds(entry).includes(workspace.id)),
                      )
                      .map((workspace) => ({ value: workspace.id, label: workspace.name })),
                  ]}
                />
                {!!automationSettings?.columns.length && (
                  <Select
                    label={translate("筛选任务队列", "Filter task queues")}
                    value={queue}
                    onValueChange={setQueue}
                    options={[
                      { value: "", label: translate("全部队列", "All Queues") },
                      ...automationSettings.columns.map((column) => ({
                        value: column.id,
                        label: column.name,
                      })),
                    ]}
                  />
                )}
                <Button
                  className="secondary"
                  onClick={() => {
                    setQuery("");
                    setSource("");
                    setProject("");
                    setQueue("");
                  }}
                >
                  {translate("清除筛选", "Clear Filter")}
                </Button>
              </div>
            </Popover>
            <Popover
              label={translate("任务动态", "Task Dynamics")}
              className="inbox-activity-menu"
              open={activityOpen}
              onOpenChange={setActivityOpen}
              side="bottom"
              align="end"
              trigger={
                <Button
                  className="inbox-header-button"
                  aria-label={translate("任务动态", "Task Dynamics")}
                >
                  <Activity size={15} />
                  <span>{translate("动态", "Dynamic")}</span>
                </Button>
              }
            >
              <div className="inbox-activity-popover">
                <strong>{translate("最近更新", "Latest Updates")}</strong>
                {[...items]
                  .sort((a, b) => b.updatedAt - a.updatedAt)
                  .slice(0, 7)
                  .map((entry) => (
                    <Button
                      key={entry.id}
                      onClick={() => {
                        setActivityOpen(false);
                        void open(entry);
                      }}
                    >
                      <span>{entry.title}</span>
                      <small>
                        {inboxStageName(entry)} ·{" "}
                        {new Date(entry.updatedAt).toLocaleTimeString(getLocale(), {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </small>
                    </Button>
                  ))}
                {!items.length && (
                  <Empty
                    size="compact"
                    className="inbox-activity-empty"
                    image={<Activity size={18} strokeWidth={1.5} />}
                    title={translate("还没有任务动态", "No task dynamics yet")}
                    description={translate(
                      "创建任务后，即可查看最新进展",
                      "Create a task to track its progress.",
                    )}
                  >
                    <Button
                      className="primary inbox-empty-action"
                      onClick={() => {
                        setActivityOpen(false);
                        create();
                      }}
                    >
                      {translate("创建第一个任务", "Create your first task")}
                    </Button>
                  </Empty>
                )}
              </div>
            </Popover>
            <Popover
              label={translate("显示设置", "Settings")}
              className="inbox-display-menu"
              side="bottom"
              align="end"
              trigger={
                <Button
                  className="inbox-header-button"
                  aria-label={translate("显示设置", "Settings")}
                >
                  <Settings2 size={15} />
                  <span>{translate("显示", "TaskInbox show")}</span>
                </Button>
              }
            >
              <div className="inbox-display-popover">
                <strong>{translate("显示列", "TaskInbox show columns")}</strong>
                {inboxStages.map((stage) => (
                  <label key={stage.id}>
                    <Checkbox
                      checked={!prefs.hidden.includes(stage.id)}
                      disabled={!prefs.hidden.includes(stage.id) && visibleStages.length === 1}
                      onChange={(event) =>
                        updatePrefs({
                          hidden: event.target.checked
                            ? prefs.hidden.filter((id) => id !== stage.id)
                            : [...prefs.hidden, stage.id],
                        })
                      }
                    />
                    {stage.label}
                  </label>
                ))}
              </div>
            </Popover>
            <RefreshButton
              title={translate("刷新任务列表", "Refresh task list")}
              disabled={!!busy}
              onRefresh={load}
            />
            <Button className="primary inbox-header-new" disabled={!!busy} onClick={() => create()}>
              <Plus size={15} />
              <span>{translate("新建任务", "New task")}</span>
            </Button>
          </header>
          {selecting && (
            <div className="inbox-batch-bar">
              <label>
                <Checkbox
                  checked={!!visible.length && visible.every((entry) => checked.includes(entry.id))}
                  onChange={(event) =>
                    setChecked(
                      event.target.checked
                        ? visible
                            .filter((entry) => !isComputerSessionExecution(entry))
                            .map((entry) => entry.id)
                        : [],
                    )
                  }
                />
                {translate("已选 ", "Archived Sessions ")}
                {checked.length}
                {translate(" 项", " Items")}
              </label>
              <Select
                label={translate("批量任务操作", "Batch task operations")}
                value=""
                disabled={!checked.length || !!busy}
                onValueChange={(value) => {
                  if (value) void batch(value as Parameters<typeof batch>[0]);
                }}
                options={[
                  { value: "", label: translate("批量操作…", "TaskInbox batch operations…") },
                  { value: "start", label: translate("开始执行", "Start") },
                  { value: "archive", label: translate("归档", "Archive") },
                  { value: "unarchive", label: translate("恢复归档", "TaskInbox restore archive") },
                  { value: "release", label: translate("释放工作区", "Release workspace") },
                ]}
              />
              <Button
                className="secondary"
                disabled={!checked.length || !!busy}
                loading={busy === "delete"}
                onClick={() => void remove(items.filter((entry) => checked.includes(entry.id)))}
              >
                <Trash2 size={14} />
                {translate("永久删除所选", "Permanently delete selected tasks")}
              </Button>
              <Button
                className="plain"
                onClick={() => {
                  setSelecting(false);
                  setChecked([]);
                }}
              >
                {translate("完成", "Client Updates Completed")}
              </Button>
            </div>
          )}
          <ComputerPageStatus status={computerStatus} onRetry={() => void load()} />
          <div className={`inbox-workbench-content${item ? " has-detail" : ""}`}>
            {!loaded && loadError ? (
              <ErrorState
                error={loadError}
                title={translate("无法读取任务", "Unable to read tasks")}
              >
                <Button className="secondary" onClick={() => void load()}>
                  {translate("重试", "Try again")}
                </Button>
              </ErrorState>
            ) : !loaded || (!items.length && computerStatus.initial) ? (
              <div className="inbox-board-loading" role="status">
                {computerStatus.retry
                  ? translate(
                      "连接执行电脑后可读取任务。",
                      "Connect to the execution computer to view this task.",
                    )
                  : translate("正在读取任务…", "Reading tasks…")}
              </div>
            ) : (
              <TaskInboxBoard
                items={visible}
                moving={moving}
                automationEnabled={automationSettings?.enabled === true}
                columns={automationSettings?.columns}
                workflowOwner={workflowOwner}
                onQueue={(entry, columnId) => manage(entry, "queue", columnId || "")}
                isReadOnly={isComputerSessionExecution}
                selectedId={item?.id}
                checked={checked}
                selecting={selecting}
                busy={!!busy}
                visibleStages={visibleStages}
                stageOrder={prefs.order}
                onReorder={(stage, target) =>
                  updatePrefs({ order: moveTaskBoardStage(prefs.order, stage, target) })
                }
                filtered={!!query || !!source || !!project || !!queue}
                onResetFilters={() => {
                  setQuery("");
                  setSource("");
                  setProject("");
                  setQueue("");
                }}
                agentName={agentName}
                projectName={projectName}
                onOpen={(entry) => void open(entry)}
                onCreate={create}
                onCheck={(id) =>
                  setChecked((previous) =>
                    previous.includes(id)
                      ? previous.filter((value) => value !== id)
                      : [...previous, id],
                  )
                }
                onSelectColumn={(entries) => {
                  setSelecting(true);
                  setChecked(entries.map((entry) => entry.id));
                }}
                onHide={(stage) => updatePrefs({ hidden: [...new Set([...prefs.hidden, stage])] })}
                onShow={(stage) =>
                  updatePrefs({ hidden: prefs.hidden.filter((id) => id !== stage) })
                }
                onDelete={(entries) => void remove(entries)}
                onMove={move}
              />
            )}
            {detail}
          </div>
        </main>
        <TaskInboxSources
          open={sources}
          onClose={() => setSources(false)}
          onOpen={(id) => {
            setSources(false);
            hub.update({ inboxTargetId: id });
          }}
        />
        {!remoteComputer && <TaskInboxArtifactPreview sessionId={item?.sessionId} />}
        {!remoteComputer && (
          <TaskInboxDeliveryPreview
            sessionId={item?.sessionId}
            resourceSessionIds={item?.resources?.map((r) => r.sessionId)}
          />
        )}
        {creating && (
          <Modal
            title={translate("新建任务", "New task")}
            className="task-inbox-create-modal"
            onClose={() => {
              if (!busy) setCreating(false);
            }}
          >
            <div>
              <div className="inbox-field">
                <span>{translate("创建阶段", "Phase")}</span>
                <Select
                  label={translate("创建阶段", "Phase")}
                  value={createStage}
                  disabled={!!busy}
                  onValueChange={(value) => setCreateStage(value as InboxBoardStage)}
                  options={inboxStages.map((stage) => ({ value: stage.id, label: stage.label }))}
                />
              </div>
              {creationQueue && (
                <p className="inbox-create-queue">
                  <ListTodo size={14} aria-hidden="true" />
                  {translate("将归入「", "TaskInbox move into «")}
                  {creationQueue.name}」
                </p>
              )}
              <TaskInboxFields
                key={creationKey.current}
                draft={draft}
                computerId={creationComputer.current}
                remoteDefaultPermissionMode={automationSettings?.defaultPermissionMode}
                taskDefaults={taskDefaults}
                disabled={!!busy}
                onChange={change}
                onImportingChange={setImportingResources}
              />
              {["review", "done"].includes(createStage) && (
                <label className="inbox-field">
                  <span>{translate("交付依据", "Basis of delivery")}</span>
                  <Textarea
                    value={evidence}
                    onChange={(event) => setEvidence(event.target.value)}
                    aria-label={translate("交付依据", "Basis of delivery")}
                    disabled={!!busy}
                    placeholder={translate(
                      "说明已完成的工作、产出位置与验证结果…",
                      "Explain completed work, output location, and validation results...",
                    )}
                  />
                  <small>
                    {translate(
                      "登记已有交付，不创建执行会话。",
                      "Register delivery, no executive session created.",
                    )}
                  </small>
                </label>
              )}
              {draft.title.trim() && createMissing && (
                <p className="inbox-create-validation" role="status">
                  {createMissing}
                </p>
              )}
              <div className="modal-actions">
                <Button className="secondary" disabled={!!busy} onClick={() => setCreating(false)}>
                  {translate("取消", "Cancel")}
                </Button>
                <Button
                  className="primary"
                  disabled={!!busy || importingResources || !!createMissing}
                  loading={busy === "create"}
                  onClick={createTask}
                >
                  {translate("创建任务", "Create task")}
                </Button>
              </div>
            </div>
          </Modal>
        )}
      </div>
    </ConversationSessionScope>
  );
}
