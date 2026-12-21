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
import { computerReference } from "../lib/computer-identity";
import { computerName, leaveComputerSession, openComputerSession } from "../lib/computer-workspace";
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
  type InboxBoardStage,
  type TaskBoardMove,
} from "./TaskInboxBoard";
import {
  TaskAutomationToolbar,
  TaskAutomationFields,
  defaultTaskAutomation,
} from "./TaskAutomation";
import { TaskInboxFields } from "./TaskInboxFields";
import { TaskSessionLink } from "./TaskSessionLink";
import { ComposerAttachments } from "./ComposerAttachments";
import { ComposerAttachmentList } from "@lumo/ui/composer";
import { TaskInboxReview } from "./TaskInboxReview";
import { TaskInboxArtifactPreview } from "./TaskInboxArtifactPreview";
import { TaskInboxDeliveryPreview } from "./TaskInboxDeliveryPreview";
import { TaskInboxResources } from "./TaskInboxResources";
import { Conversation } from "./Conversation";
import { MessageMarkdown } from "./MessageMarkdown";
import { ResizeHandle } from "./ResizeHandle";
import "./TaskInbox.less";
import { taskBoardStageOrder, moveTaskBoardStage } from "../lib/task-board-columns";

type View = "all" | "attention" | "running" | "review" | "done" | "archived";
type DetailTab = "task" | "session" | "review" | "source" | "resources";
type Preferences = {
  hidden: InboxBoardStage[];
  order: InboxBoardStage[];
  compact: boolean;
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
      compact: !!saved.compact,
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
      compact: false,
      sidebar: true,
      sidebarWidth: 220,
      detailWidth: 760,
    };
  }
}
const viewNames: Record<View, string> = {
  all: "全部任务",
  archived: "已归档",
  attention: "需要我处理",
  running: "执行中的任务",
  review: "待审核",
  done: "已完成",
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
  const [items, setItems] = useState<TaskInboxItem[]>([]);
  const [loaded, setLoaded] = useState(false),
    [loadError, setLoadError] = useState("");
  const [item, setItem] = useState<TaskInboxItem>();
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
  const [rework, setRework] = useState<TaskInboxItem>(),
    [reviewNote, setReviewNote] = useState("");
  const [view, setView] = useState<View>("all"),
    [project, setProject] = useState("");
  const [query, setQuery] = useState(""),
    [source, setSource] = useState("");
  const [selecting, setSelecting] = useState(false),
    [checked, setChecked] = useState<string[]>([]);
  const [prefs, setPrefs] = useState<Preferences>(preferences);
  const [filtersOpen, setFiltersOpen] = useState(false),
    [displayOpen, setDisplayOpen] = useState(false),
    [activityOpen, setActivityOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [moving, setMoving] = useState<TaskBoardMove>();
  const [automationSettings, setAutomationSettings] = useState<TaskAutomationSettings>();
  const [queue, setQueue] = useState("");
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
    setPanelLoading(true);
    setPanelError("");
    void taskInbox.get(panel.taskId).then(
      (full) => {
        if (active.current !== token) return;
        setItem(full);
        setDraft(inboxDraft(full));
        setTab(
          full.executionWaiting
            ? "session"
            : ["review", "done"].includes(taskInboxStage(full))
              ? "review"
              : "task",
        );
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
  }, [panel?.taskId, panel?.openRevision, panelRetry]);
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
    hub.workspaces.find((workspace) => workspace.id === id)?.name || (id ? "原项目" : "独立任务");
  const agentName = (id: string) =>
    hub.agents.find((agent) => agent.id === id)?.name || "未选择执行器";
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
      const stage = taskInboxStage(full);
      setTab(
        stage === "running" && !full.recordedStage
          ? "session"
          : full.recordedStage || stage === "review" || stage === "done"
            ? "review"
            : "task",
      );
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
      await load(false);
    }
  };
  const replace = (updated: TaskInboxItem) => {
    setItems((previous) => {
      if (previous.some((entry) => entry.id === updated.id && entry.revision > updated.revision))
        return previous;
      return [...previous.filter((entry) => entry.id !== updated.id), updated].sort(
        (a, b) => (a.order || 0) - (b.order || 0),
      );
    });
    setItem((previous) =>
      previous?.id === updated.id && previous.revision <= updated.revision ? updated : previous,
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
    if (queue)
      next.automation = { ...defaultTaskAutomation(), ...next.automation, columnId: queue };
    setDraft(next);
    setCreateStage(stage);
    setEvidence("");
    creationKey.current = uid();
    setCreating(true);
  };
  const remove = async (entries: TaskInboxItem[]) => {
    entries = entries.filter((entry) => !isComputerSessionExecution(entry));
    if (!entries.length || pending.current) return;
    if (
      !(await confirmAction(
        `永久删除这 ${entries.length} 项任务？运行中的任务会先停止。删除后无法恢复，关联执行会话将同步归档。工作区先备份再清理；无法安全清理时保留任务并给出原因，正式成果继续保留。`,
        { title: "永久删除任务", confirmText: "永久删除", danger: true },
      ))
    )
      return;
    await perform("delete", async () => {
      const removed: string[] = [];
      const results: { title: string; result: string }[] = [];
      for (const entry of entries) {
        try {
          await taskInbox.remove([entry]);
          removed.push(entry.id);
          results.push({ title: entry.title, result: "已删除任务，正式成果保留" });
        } catch (error) {
          results.push({ title: entry.title, result: errorText(error) });
        }
      }
      if (itemRef.current && removed.includes(itemRef.current.id)) setItem(undefined);
      setChecked((previous) => previous.filter((id) => !removed.includes(id)));
      if (removed.length === entries.length)
        message(`已永久删除 ${removed.length} 项任务。`, "success");
      else if (panel) message(results[0].result, "error");
      else setBatchResults(results);
    });
  };

  const manage = (entry: TaskInboxItem, action: TaskInboxAction["action"], note?: string) =>
    void perform(action, async () => {
      const updated = await taskInbox.action(entry, { action, note });
      replace(updated);
      setDraft(inboxDraft(updated));
    });
  const batch = async (
    action: "start" | "archive" | "unarchive" | "enable-auto" | "pause-auto" | "release",
  ) => {
    const entries = items.filter((entry) => checked.includes(entry.id));
    const names = {
      start: "开始执行",
      archive: "归档",
      unarchive: "恢复",
      "enable-auto": "允许自动执行",
      "pause-auto": "暂停自动执行",
      release: "释放工作区",
    };
    const preview = entries.map((entry) => {
      let reason = isComputerSessionExecution(entry) ? "请在原会话处理" : "";
      if (entry.controlPending) reason = "等待停止回执";
      if (
        ["archive", "release"].includes(action) &&
        taskInboxStage(entry) === "running" &&
        !entry.recordedStage
      )
        reason = "执行仍在进行，请先停止";
      if (action === "archive" && entry.management?.archivedAt) reason = "已经归档";
      if (action === "unarchive" && !entry.management?.archivedAt) reason = "任务未归档";
      if (action === "enable-auto" && entry.recordedStage) reason = "登记任务使用已有进度或交付";
      if (action === "release" && !entry.management?.workspace) reason = "没有独立工作区";
      if (action === "release" && entry.management?.workspace?.custom)
        reason = "用户指定目录由用户管理，保留原目录";
      if (["start", "enable-auto"].includes(action) && !reason)
        reason =
          taskInboxMissing(entry) ||
          (action === "start" ? taskInboxExecutionUnavailable(entry, hub) : "");
      if (action === "release" && entry.management?.workspace?.status === "released")
        reason = "现场已经释放";
      if (action === "release" && taskInboxStage(entry) !== "done" && !entry.management?.archivedAt)
        reason = "请先验收或归档，以便保存成果后释放";
      if (action === "start" && (entry.management?.archivedAt || taskInboxStage(entry) !== "ready"))
        reason = "需要处于未归档的待执行阶段";
      return { entry, reason };
    });
    const eligible = preview.filter((value) => !value.reason);
    const skipped = preview
      .filter((value) => value.reason)
      .map(({ entry, reason }) => `${entry.title}：${reason}`)
      .join("\n");
    if (
      !(await confirmAction(
        `${names[action]}：可处理 ${eligible.length} 项，跳过 ${preview.length - eligible.length} 项。${action === "unarchive" ? "恢复后自动执行保持暂停。" : action === "release" ? "将先保存成果并检查工作区归属、修改和活动进程，无法安全释放的任务会保留现场。" : ""}${skipped ? `\n\n跳过事项：\n${skipped}` : ""}`,
        { title: "批量操作预检", confirmText: names[action] },
      ))
    )
      return;
    await perform("batch", async () => {
      const results: { title: string; result: string }[] = [];
      for (const { entry, reason } of preview) {
        if (reason) {
          results.push({ title: entry.title, result: `跳过：${reason}` });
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
          results.push({ title: entry.title, result: "已完成" });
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
    if (current === "review" && stage === "running") {
      setRework(entry);
      setReviewNote("");
      return;
    }
    void perform("move", async () => {
      setMoving({ id: entry.id, stage, beforeId });
      try {
        let task = entry;
        if (
          (current === "clarify" && stage === "ready") ||
          ((current === "clarify" || current === "ready") && stage === "running")
        ) {
          task = await taskInbox.get(entry.id);
          const missing = taskInboxMissing(task);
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
      message("任务已保存。", "success");
    });
  const confirmReady = () =>
    void perform("ready", async () => {
      if (!item) return;
      const ready = await taskInbox.update(item, "ready", draft);
      replace(ready);
      setDraft(inboxDraft(ready));
      message("已确认，任务进入待执行。", "success");
    });
  const start = () =>
    void perform("start", async () => {
      if (!item) return;
      if (taskInboxMissing({ ...item, ...draft }))
        throw new Error(taskInboxMissing({ ...item, ...draft }));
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
    if (!item || pending.current) throw Error("任务正在更新，请稍后再关联。");
    pending.current = true;
    setBusy("link-session");
    try {
      let target = item;
      if (JSON.stringify(draft) !== JSON.stringify(inboxDraft(item))) {
        target = await taskInbox.update(item, "edit", {
          ...draft,
          automation: { ...defaultTaskAutomation(), ...draft.automation, enabled: false },
        });
        replace(target);
        setDraft(inboxDraft(target));
      }
      const linked = await taskInbox.action(target, { action: "link-session", note: sessionId });
      replace(linked);
      setDraft(inboxDraft(linked));
      setTab("session");
      message("已关联原会话，可直接在这里继续跟进。", "success");
    } finally {
      pending.current = false;
      setBusy("");
      await load(false);
    }
  };
  const createTask = () =>
    void perform("create", async () => {
      if (!draft.title.trim()) throw new Error("请填写任务名称");
      if (["ready", "running"].includes(createStage)) {
        const missing = taskInboxMissing({
          ...draft,
          projectRequired: false,
          requiredParameters: [],
        });
        if (missing) throw new Error(missing);
      }
      if (["review", "done"].includes(createStage) && !evidence.trim())
        throw new Error("请填写交付依据");
      const created = await computerTaskClient(creationComputer.current).create(
        draft,
        createStage,
        creationKey.current,
        evidence,
      );
      replace(created);
      setCreating(false);
      setItem(created);
      setDraft(inboxDraft(created));
      setTab(
        createStage === "running"
          ? "session"
          : ["review", "done"].includes(createStage)
            ? "review"
            : "task",
      );
      message("任务已创建。", "success");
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
  const remoteComputer = computerReference(item?.id)?.deviceId;
  const session = item?.sessionId
    ? hub.sessions.find((entry) => entry.id === item.sessionId)
    : undefined;
  const executionAvailable = item?.executionLinked && (session || remoteSession);
  const executionIsMainSession = !!panel && !!item?.sessionId && panel.sessionId === item.sessionId;
  const editable =
    !!item && item.state === "pending" && !item.recordedStage && !item.management?.archivedAt;
  const canLinkSession = editable && !item.sessionId && !item.runId;
  const executionUnavailable = item
    ? taskInboxExecutionUnavailable({ ...item, ...draft }, hub)
    : "";
  const createMissing = !draft.title.trim()
    ? "请填写任务名称"
    : createStage === "clarify"
      ? ""
      : createStage === "review" || createStage === "done"
        ? !evidence.trim()
          ? "请填写交付依据"
          : ""
        : taskInboxMissing({ ...draft, projectRequired: false, requiredParameters: [] }) ||
          (createStage === "running" ? taskInboxExecutionUnavailable(draft, hub) : "");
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
      aria-label="任务详情"
      style={{ "--inbox-detail-width": `${prefs.detailWidth}px` } as CSSProperties}
    >
      {!panel && !expanded && (
        <ResizeHandle
          label="调整任务详情宽度"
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
            {panel ? taskInboxStatus(item) : inboxStageName(item)}
          </span>
          <div>
            {panel ? (
              <Button
                className="secondary inbox-open-management"
                onClick={() => localHub.update({ page: "inbox", inboxTargetId: item.id })}
              >
                前往任务管理
                <ArrowUpRight size={14} aria-hidden="true" />
              </Button>
            ) : (
              <Button
                className="icon-button"
                aria-label={expanded ? "收起任务详情" : "展开任务详情"}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </Button>
            )}
            <Menu
              label="任务更多操作"
              items={[
                ...(item.management?.workspaceCleanupRequested
                  ? [
                      {
                        label: "取消空间清理",
                        disabled: !!busy,
                        onSelect: () => manage(item, "cancel-cleanup"),
                      },
                    ]
                  : []),
                {
                  label: item.management?.archivedAt ? "恢复归档任务" : "归档任务",
                  disabled: !!busy || (taskInboxStage(item) === "running" && !item.recordedStage),
                  onSelect: () =>
                    manage(item, item.management?.archivedAt ? "unarchive" : "archive"),
                },
                {
                  label: item.automation?.enabled ? "暂停自动执行" : "允许自动执行",
                  disabled: !!busy || !!item.management?.archivedAt || !!item.recordedStage,
                  onSelect: () =>
                    manage(item, item.automation?.enabled ? "pause-auto" : "enable-auto"),
                },
                {
                  label: "恢复工作区",
                  disabled: !!busy || item.management?.workspace?.status !== "released",
                  onSelect: () => manage(item, "restore-workspace"),
                },
                {
                  label: "释放工作区",
                  disabled:
                    !!busy ||
                    !item.management?.workspace ||
                    item.management.workspace.custom ||
                    item.management.workspace.status === "released" ||
                    taskInboxStage(item) === "running",
                  onSelect: () => {
                    void confirmAction(
                      "释放前会保存成果并核对活动进程、忽略文件和归属；检查失败时保留现场。",
                      { title: "释放任务工作区", confirmText: "检查并释放" },
                    ).then((confirmed) => {
                      if (confirmed) manage(item, "release");
                    });
                  },
                },
                {
                  label: "永久删除任务",
                  danger: true,
                  disabled: !!busy,
                  onSelect: () => void remove([item]),
                },
              ]}
            />
            <Button
              className="icon-button"
              aria-label="关闭任务详情"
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
          <span className="computer-task-source">在 {computerName(remoteComputer)} 执行</span>
        )}
      </header>
      <div className="inbox-detail-tabs" role="group" aria-label="任务详情内容">
        {(
          [
            ["task", "任务"],
            ["session", "执行会话"],
            ["review", "交付与审核"],
            ["resources", "关联资源"],
            ["source", "来源记录"],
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
              <section className="inbox-session-binding" aria-label="执行会话关联">
                <MessageSquare size={17} aria-hidden="true" />
                <div>
                  <strong>{item.sessionId ? session?.name || "已关联执行会话" : "执行会话"}</strong>
                  <p>
                    {item.sessionId
                      ? "在原会话中查看进展、补充要求并继续跟进。"
                      : "已有会话在跟进此任务，可直接关联。"}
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
                  <Button type="button" className="secondary" onClick={() => setTab("session")}>
                    查看会话
                  </Button>
                )}
              </section>
            )}
            {editable ? (
              <>
                <div className="inbox-editor-fields">
                  <TaskInboxFields
                    key={item.id}
                    draft={draft}
                    computerId={remoteComputer}
                    item={item}
                    disabled={!!busy}
                    onChange={change}
                    onImportingChange={setImportingResources}
                  />
                  {item.clarificationNote && taskInboxStage(item) === "clarify" && (
                    <p className="inbox-clarification-note">待澄清：{item.clarificationNote}</p>
                  )}
                </div>
                <footer className="inbox-editor-footer">
                  <div className="inbox-editor-actions">
                    <Button
                      className="secondary"
                      disabled={!!busy || importingResources || !draft.title.trim()}
                      loading={busy === "save"}
                      onClick={saveDraft}
                    >
                      保存任务
                    </Button>
                    {taskInboxStage(item) === "clarify" && (
                      <Button
                        className="secondary"
                        disabled={
                          !!busy || importingResources || !!taskInboxMissing({ ...item, ...draft })
                        }
                        loading={busy === "ready"}
                        onClick={confirmReady}
                      >
                        确认待执行
                      </Button>
                    )}
                    <Button
                      className="primary"
                      aria-describedby={
                        importingResources ||
                        executionUnavailable ||
                        taskInboxMissing({ ...item, ...draft })
                          ? "inbox-execution-hint"
                          : undefined
                      }
                      disabled={
                        !!busy ||
                        importingResources ||
                        !!executionUnavailable ||
                        !!taskInboxMissing({ ...item, ...draft })
                      }
                      loading={busy === "start"}
                      onClick={start}
                    >
                      {taskInboxStage(item) === "clarify" ? "确认并执行" : "开始执行"}
                    </Button>
                  </div>
                  {(importingResources ||
                    taskInboxMissing({ ...item, ...draft }) ||
                    executionUnavailable) && (
                    <p className="inbox-muted" id="inbox-execution-hint" role="status">
                      {(importingResources && "正在添加附件，请完成后保存或执行。") ||
                        taskInboxMissing({ ...item, ...draft }) ||
                        executionUnavailable}
                    </p>
                  )}
                </footer>
              </>
            ) : (
              <>
                <h3>任务目标</h3>
                <MessageMarkdown text={item.instruction} />
                {item.note && (
                  <>
                    <h3>补充要求</h3>
                    <MessageMarkdown text={taskInboxNoteText(item.note)} />
                  </>
                )}
                {!!item.attachments?.length && (
                  <>
                    <h3>任务附件</h3>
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
                  <span>项目</span>
                  <span>
                    {taskInboxWorkspaceIds(item).map(projectName).join("、") || projectName("")}
                  </span>
                  <span>执行器</span>
                  <span>{agentName(item.agentId)}</span>
                  <span>当前状态</span>
                  <span>{inboxStageName(item)}</span>
                </div>
                {taskInboxStage(item) === "ready" &&
                  item.executionLinked &&
                  !item.management?.archivedAt && (
                    <Button
                      className="primary"
                      disabled={!!busy || !!executionUnavailable}
                      loading={busy === "start"}
                      onClick={start}
                    >
                      继续执行
                    </Button>
                  )}
                {executionUnavailable && taskInboxStage(item) === "ready" && (
                  <p className="inbox-muted" role="status">
                    {executionUnavailable}
                  </p>
                )}
              </>
            )}
            {!item.management?.archivedAt && (
              <>
                {!editable && (
                  <>
                    <TaskAutomationFields
                      draft={draft}
                      item={item}
                      disabled={!!busy}
                      onChange={change}
                    />
                    <Button
                      className="secondary"
                      disabled={!!busy}
                      loading={busy === "policy"}
                      onClick={() =>
                        void perform("policy", async () => {
                          const updated = await taskInbox.update(item, "policy", draft);
                          replace(updated);
                          setDraft(inboxDraft(updated));
                        })
                      }
                    >
                      保存后续执行策略
                    </Button>
                  </>
                )}
                {remoteComputer === workflowOwner &&
                  !!automationSettings &&
                  (!!item.automation?.columnId || !!automationSettings.columns.length) && (
                    <div className="inbox-field">
                      <span>任务队列</span>
                      <Select
                        label="任务队列"
                        disabled={!!busy}
                        value={item.automation?.columnId || ""}
                        onValueChange={(value) => manage(item, "queue", value)}
                        options={[
                          { value: "", label: "默认队列" },
                          ...(item.automation?.columnId &&
                          !automationSettings.columns.some(
                            (column) => column.id === item.automation?.columnId,
                          )
                            ? [
                                {
                                  value: item.automation.columnId,
                                  label: "队列已不可用，请重新选择",
                                  disabled: true,
                                },
                              ]
                            : []),
                          ...automationSettings.columns.map((column) => ({
                            value: column.id,
                            label: column.name,
                          })),
                        ]}
                      />
                    </div>
                  )}
              </>
            )}
          </div>
        )}
        {panel && tab === "session" && executionIsMainSession && (
          <Empty size="compact" image={<ListTodo />} title="执行会话已在左侧打开">
            <Button className="secondary" onClick={panel.onClose}>
              返回执行会话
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
            title={item.sessionId ? "关联会话暂不可用" : "任务尚无执行会话"}
            description={
              item.sessionId
                ? "任务记录仍然保留，可刷新后重试。"
                : item.recordedStage
                  ? "此任务已有登记记录，可在交付与审核中查看依据。"
                  : "可关联已有会话直接跟进，也可确认任务说明后开始执行。"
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
              刷新任务
            </Button>
          </Empty>
        )}
        {tab === "review" && (
          <TaskInboxReview
            key={item.id}
            item={item}
            busy={!!busy || !!item.management?.archivedAt}
            reworkUnavailable={taskInboxExecutionUnavailable(item, hub)}
            onRecordReview={(note) =>
              void perform("record-review", async () => {
                replace(await taskInbox.action(item, { action: "record-review", note }));
                message("交付已登记，等待审核。", "success");
              })
            }
            onAccept={() =>
              void perform("accept", async () => {
                replace(await taskInbox.review(item, "approve"));
                message("交付已通过审核。", "success");
              })
            }
            onRework={() => {
              setRework(item);
              setReviewNote("");
            }}
            onSession={() => setTab("session")}
          />
        )}
        {tab === "source" && (
          <div className="inbox-detail-document">
            <h3>采集来源</h3>
            <p>
              {taskSourceLabel(item.source.kind)} · {item.source.name}
            </p>
            {item.source.sessionId && (
              <Button
                className="secondary"
                onClick={() => {
                  const remote = computerReference(item.source.sessionId);
                  if (remote) {
                    openComputerSession(remote.deviceId, remote.id);
                    return;
                  }
                  leaveComputerSession();
                  const source = hub.sessions.find((s) => s.id === item.source.sessionId);
                  if (!source) {
                    message("来源会话已移除，任务记录仍然保留。", "error");
                    return;
                  }
                  hub.update({
                    page: "workbench",
                    activeSession: source.id,
                    activeWorkspace: source.workspaceId,
                  });
                }}
              >
                打开来源会话
              </Button>
            )}
            <p className="inbox-muted">{new Date(item.createdAt).toLocaleString("zh-CN")}</p>
            <h3>发现依据</h3>
            <MessageMarkdown text={item.source.evidence || "未附发现依据。"} />
            <h3>原始提案</h3>
            <MessageMarkdown text={item.original?.instruction || item.instruction} />
            {item.source.eventId && <p className="inbox-muted">事件：{item.source.eventId}</p>}
          </div>
        )}
        {tab === "resources" && (
          <TaskInboxResources key={item.id} item={item} disabled={!!busy} onChange={replace} />
        )}
      </div>
    </section>
  );
  const reworkModal = rework && (
    <Modal
      title="提出修改"
      className="task-inbox-rework-modal"
      onClose={() => {
        if (!busy) setRework(undefined);
      }}
    >
      <div>
        <p className="inbox-muted">
          修改意见会发送到本任务的原执行会话，上一轮交付与审核记录保留。
        </p>
        <label className="inbox-field">
          <span>修改意见</span>
          <Textarea
            value={reviewNote}
            onChange={(event) => setReviewNote(event.target.value)}
            aria-label="修改意见"
            disabled={!!busy}
            placeholder="具体需要修改哪些内容？"
          />
        </label>
        <div className="modal-actions">
          <Button className="secondary" disabled={!!busy} onClick={() => setRework(undefined)}>
            取消
          </Button>
          <Button
            className="primary"
            disabled={!!busy || !reviewNote.trim() || !!taskInboxExecutionUnavailable(rework, hub)}
            loading={busy === "rework"}
            onClick={() =>
              void perform("rework", async () => {
                const updated = await taskInbox.review(rework, "changes", reviewNote);
                replace(updated);
                setItem(updated);
                setTab("session");
                setRework(undefined);
              })
            }
          >
            提交修改并继续
          </Button>
        </div>
      </div>
    </Modal>
  );

  if (panel)
    return (
      <ConversationSessionScope value={item?.sessionId}>
        <div className="task-inbox-page task-board-page task-inbox-panel">
          {panelLoading ? (
            <div className="inbox-board-loading" role="status">
              正在读取任务详情…
            </div>
          ) : panelError ? (
            <ErrorState title="无法读取任务详情" error={panelError}>
              <Button className="secondary" onClick={() => setPanelRetry((value) => value + 1)}>
                重试
              </Button>
            </ErrorState>
          ) : item ? (
            detail
          ) : (
            <Empty
              size="compact"
              image={<ListTodo />}
              title="任务已移除"
              description="可以继续在会话中查看原有执行记录。"
            />
          )}
          {loadError && !panelError && (
            <p className="inbox-panel-refresh-error" role="status">
              状态刷新失败：{loadError}
            </p>
          )}
          {panel.visible && reworkModal}
        </div>
      </ConversationSessionScope>
    );
  return (
    <ConversationSessionScope value={item?.sessionId}>
      {batchResults && (
        <Modal title="批量操作结果" onClose={() => setBatchResults(undefined)}>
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
          aria-label="任务管理导航"
          aria-hidden={!prefs.sidebar}
        >
          <div className="inbox-sidebar-content" inert={!prefs.sidebar}>
            <div className="inbox-sidebar-title">
              <span>任务</span>
              <Button
                className="icon-button"
                aria-label="收起任务导航"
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
                新建任务
              </Button>
              <div className="inbox-sidebar-label">任务视图</div>
              <nav aria-label="任务视图">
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
                    {computerPage.scope === "all" ? "本机任务队列" : "任务队列"}
                  </div>
                  <nav aria-label="任务队列" ref={queueList}>
                    {automationSettings.columns.map((column) => (
                      <Button
                        key={column.id}
                        data-queue-id={column.id}
                        className={`inbox-sidebar-view${queue === column.id ? " active" : ""}`}
                        aria-label={`查看队列：${column.name}`}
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
                  <div className="inbox-sidebar-label">项目任务</div>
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
                            aria-label={`${folded ? "展开" : "收起"}项目任务：${projectName(id)}`}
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
                            aria-label={`筛选项目：${projectName(id)}`}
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
                                aria-label={`查看项目任务：${entry.title}`}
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
                    localHub.notify("接入配置由执行电脑管理，请在该电脑的设置中查看。");
                    return;
                  }
                  setSources(true);
                }}
              >
                <Cable size={16} aria-hidden="true" />
                <span>接入与测试</span>
                <ChevronRight size={14} aria-hidden="true" />
              </Button>
            </footer>
            <ResizeHandle
              label="调整任务导航宽度"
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
                aria-label="展开任务导航"
                onClick={() => updatePrefs({ sidebar: true })}
              >
                <PanelLeft size={17} />
              </Button>
            )}
            <Select
              label="任务视图"
              value={view}
              onValueChange={(value) => chooseView(value as View, project, queue)}
              options={views.map(({ id }) => ({ value: id, label: viewNames[id] }))}
            />
            <ComputerScopePicker section="tasks" />
            {project && <span className="inbox-header-scope">{projectName(project)}</span>}
            {queue && (
              <span className="inbox-header-scope">
                {automationSettings?.columns.find((column) => column.id === queue)?.name}
              </span>
            )}
            <span className="inbox-header-spacer" />
            <TaskAutomationToolbar
              deviceId={
                ["local", "all"].includes(computerPage.scope) ? undefined : computerPage.scope
              }
              version={version}
              onSettings={setAutomationSettings}
              onQueueCreated={(id) => {
                updatePrefs({ sidebar: true });
                chooseView("all", "", id);
              }}
            />
            <Popover
              label="任务筛选"
              className="inbox-filter-menu"
              open={filtersOpen}
              onOpenChange={setFiltersOpen}
              side="bottom"
              align="end"
              trigger={
                <Button
                  className={`inbox-header-button${query || source || project || queue ? " active" : ""}`}
                  aria-label="任务筛选"
                >
                  <Filter size={15} />
                  <span>筛选</span>
                </Button>
              }
            >
              <div className="inbox-filter-popover">
                <SearchInput
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label="搜索任务"
                  placeholder="搜索任务…"
                />
                <Select
                  label="筛选来源"
                  value={source}
                  onValueChange={setSource}
                  options={[
                    { value: "", label: "全部来源" },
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
                    ).map((kind) => ({ value: kind, label: taskSourceLabel(kind) })),
                  ]}
                />
                <Select
                  label="筛选项目"
                  value={project}
                  onValueChange={setProject}
                  options={[
                    { value: "", label: "全部项目" },
                    ...hub.workspaces
                      .filter((workspace) =>
                        items.some((entry) => taskInboxWorkspaceIds(entry).includes(workspace.id)),
                      )
                      .map((workspace) => ({ value: workspace.id, label: workspace.name })),
                  ]}
                />
                {!!automationSettings?.columns.length && (
                  <Select
                    label="筛选任务队列"
                    value={queue}
                    onValueChange={setQueue}
                    options={[
                      { value: "", label: "全部队列" },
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
                  清除筛选
                </Button>
              </div>
            </Popover>
            <Popover
              label="任务动态"
              className="inbox-activity-menu"
              open={activityOpen}
              onOpenChange={setActivityOpen}
              side="bottom"
              align="end"
              trigger={
                <Button className="inbox-header-button" aria-label="任务动态">
                  <Activity size={15} />
                  <span>动态</span>
                </Button>
              }
            >
              <div className="inbox-activity-popover">
                <strong>最近更新</strong>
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
                        {new Date(entry.updatedAt).toLocaleTimeString("zh-CN", {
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
                    title="还没有任务动态"
                    description="创建任务后，即可查看最新进展"
                  >
                    <Button
                      className="primary inbox-empty-action"
                      onClick={() => {
                        setActivityOpen(false);
                        create();
                      }}
                    >
                      创建第一个任务
                    </Button>
                  </Empty>
                )}
              </div>
            </Popover>
            <Popover
              label="显示设置"
              className="inbox-display-menu"
              open={displayOpen}
              onOpenChange={setDisplayOpen}
              side="bottom"
              align="end"
              trigger={
                <Button className="inbox-header-button" aria-label="显示设置">
                  <Settings2 size={15} />
                  <span>显示</span>
                </Button>
              }
            >
              <div className="inbox-display-popover">
                <strong>显示列</strong>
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
                <label>
                  <Checkbox
                    checked={prefs.compact}
                    onChange={(event) => updatePrefs({ compact: event.target.checked })}
                  />
                  紧凑间距
                </label>
                <Button
                  className="secondary"
                  onClick={() => {
                    setSelecting(!selecting);
                    setChecked([]);
                    setDisplayOpen(false);
                  }}
                >
                  批量管理
                </Button>
              </div>
            </Popover>
            <RefreshButton title="刷新任务列表" disabled={!!busy} onRefresh={load} />
            <Button className="primary inbox-header-new" disabled={!!busy} onClick={() => create()}>
              <Plus size={15} />
              <span>新建任务</span>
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
                已选 {checked.length} 项
              </label>
              <Select
                label="批量任务操作"
                value=""
                disabled={!checked.length || !!busy}
                onValueChange={(value) => {
                  if (value) void batch(value as Parameters<typeof batch>[0]);
                }}
                options={[
                  { value: "", label: "批量操作…" },
                  { value: "start", label: "开始执行" },
                  { value: "enable-auto", label: "允许自动执行" },
                  { value: "pause-auto", label: "暂停自动执行" },
                  { value: "archive", label: "归档" },
                  { value: "unarchive", label: "恢复归档" },
                  { value: "release", label: "释放工作区" },
                ]}
              />
              <Button
                className="secondary"
                disabled={!checked.length || !!busy}
                loading={busy === "delete"}
                onClick={() => void remove(items.filter((entry) => checked.includes(entry.id)))}
              >
                <Trash2 size={14} />
                永久删除所选
              </Button>
              <Button
                className="plain"
                onClick={() => {
                  setSelecting(false);
                  setChecked([]);
                }}
              >
                完成
              </Button>
            </div>
          )}
          <ComputerPageStatus status={computerStatus} onRetry={() => void load()} />
          <div className={`inbox-workbench-content${item ? " has-detail" : ""}`}>
            {!loaded && loadError ? (
              <ErrorState error={loadError} title="无法读取任务">
                <Button className="secondary" onClick={() => void load()}>
                  重试
                </Button>
              </ErrorState>
            ) : !loaded || (!items.length && computerStatus.initial) ? (
              <div className="inbox-board-loading" role="status">
                {computerStatus.retry ? "连接执行电脑后可读取任务。" : "正在读取任务…"}
              </div>
            ) : (
              <TaskInboxBoard
                items={visible}
                moving={moving}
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
                compact={prefs.compact}
                filtered={!!query || !!source || !!project || !!queue}
                onResetFilters={() => {
                  setQuery("");
                  setSource("");
                  setProject("");
                  setQueue("");
                }}
                agentName={agentName}
                projectName={projectName}
                canExecute={(entry) => !taskInboxExecutionUnavailable(entry, hub)}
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
                onRework={(entry) => {
                  setRework(entry);
                  setReviewNote("");
                }}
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
            title="新建任务"
            className="task-inbox-create-modal"
            onClose={() => {
              if (!busy) setCreating(false);
            }}
          >
            <div>
              <div className="inbox-field">
                <span>创建阶段</span>
                <Select
                  label="创建阶段"
                  value={createStage}
                  disabled={!!busy}
                  onValueChange={(value) => setCreateStage(value as InboxBoardStage)}
                  options={inboxStages.map((stage) => ({ value: stage.id, label: stage.label }))}
                />
              </div>
              {!!automationSettings?.columns.length && (
                <div className="inbox-field">
                  <span>任务队列</span>
                  <Select
                    label="新任务所属队列"
                    value={draft.automation?.columnId || ""}
                    disabled={!!busy}
                    onValueChange={(columnId) =>
                      change("automation", {
                        ...defaultTaskAutomation(),
                        ...draft.automation,
                        columnId: columnId || undefined,
                      })
                    }
                    options={[
                      { value: "", label: "默认队列" },
                      ...automationSettings.columns.map((column) => ({
                        value: column.id,
                        label: column.name,
                      })),
                    ]}
                  />
                </div>
              )}
              <TaskInboxFields
                key={creationKey.current}
                draft={draft}
                computerId={creationComputer.current}
                disabled={!!busy}
                onChange={change}
                onImportingChange={setImportingResources}
              />
              {["review", "done"].includes(createStage) && (
                <label className="inbox-field">
                  <span>交付依据</span>
                  <Textarea
                    value={evidence}
                    onChange={(event) => setEvidence(event.target.value)}
                    aria-label="交付依据"
                    disabled={!!busy}
                    placeholder="说明已完成的工作、产出位置与验证结果…"
                  />
                  <small>登记已有交付，不创建执行会话。</small>
                </label>
              )}
              {draft.title.trim() && createMissing && (
                <p className="inbox-create-validation" role="status">
                  {createMissing}
                </p>
              )}
              <div className="modal-actions">
                <Button className="secondary" disabled={!!busy} onClick={() => setCreating(false)}>
                  取消
                </Button>
                <Button
                  className="primary"
                  disabled={!!busy || importingResources || !!createMissing}
                  loading={busy === "create"}
                  onClick={createTask}
                >
                  创建任务
                </Button>
              </div>
            </div>
          </Modal>
        )}
        {reworkModal}
      </div>
    </ConversationSessionScope>
  );
}
