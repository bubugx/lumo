import { NavigationModal } from "./NavigationModal";
import {
  MobileActionSheet,
  MobileActionSheetItem,
  MobileActionSheetPanel,
} from "./MobileActionSheet";
import { MobileHeaderButton, MobilePageHeader } from "./MobilePageHeader";
import { MobileTaskFooter } from "./MobileTaskFooter";
import { useBrowserOverlayBack } from "./navigation";
import { connectionMessage, localize, mobileLanguage } from "./mobile-copy";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import * as Crypto from "expo-crypto";
import {
  inboxCollaborationTaskId,
  taskInboxMissing,
  taskInboxStatus,
  taskInboxStage,
  taskInboxNoteText,
  type TaskInboxAction,
  taskSourceLabel,
  type TaskDefaultsSettings,
  type TaskInboxDraft,
  type TaskInboxItem,
  type TaskInboxPage,
} from "@lumo/protocol/task-inbox";
import {
  scheduleSettingsKeys,
  type RemoteSchedule,
  type ScheduleSettings,
} from "@lumo/protocol/task-center";
import { scheduleExclusionText } from "@lumo/protocol/schedule-exclusions";
import { teamWorkspaceCapability } from "@lumo/protocol/team-chat";
import { connection, type ConnectionState } from "./connection";
import { Action, ChoiceChip, Pressable } from "./MobileControls";
import { FormField, FormInput, FormRow, FormSelect, SearchInput } from "./MobileFormControls";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";
import Ionicons from "./MobileIcon";
import { TaskInboxGuide } from "./TaskInboxGuide";
import { TaskIndicator, type TaskIndicators } from "./TaskIndicator";
import { compactControl, mobilePanelText } from "./mobile-control-size";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TaskModelSettings } from "./TaskModelSettings";
import { MemberTeamTasks } from "./MemberTeamTasks";
import { MobileTabs } from "./MobileTabs";
import { TaskLoadError, TaskLoadState } from "./TaskLoadState";
import { MobileEmptyState } from "./MobileEmptyState";
import {
  memberTeamDeliveryCapability,
  memberTeamTasksCapability,
  type CollaborationTeam,
} from "@lumo/protocol/team-collaboration";
import { taskAgentPatch, taskModelUnavailable } from "./task-model-settings";
import {
  taskArchived,
  taskCanStart,
  taskCenterSupport,
  taskFilterCounts,
  taskFilters,
  taskMatches,
  type TaskFilter,
} from "./task-center-state";

type Choice = {
  title: string;
  value: string;
  options: { value: string; label: string }[];
  select: (value: string) => void;
};
const noPage: TaskInboxPage = {
  items: [],
  total: 0,
  counts: { pending: 0, started: 0, dismissed: 0 },
};
type ScheduleList = { items: RemoteSchedule[]; total: number };
type ListSection = "inbox" | "schedules";
type ListRead = { version: string; append: boolean; promise: Promise<void> };
const date = (value: number) =>
  value
    ? new Date(value).toLocaleString(mobileLanguage.getLocale(), {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const frequencies: { value: ScheduleSettings["frequency"]; label: string }[] = [
  {
    value: "daily",
    get label() {
      return localize("每天", "Daily");
    },
  },
  {
    value: "weekdays",
    get label() {
      return localize("工作日", "Weekdays");
    },
  },
  {
    value: "weekly",
    get label() {
      return localize("每周", "Weekly");
    },
  },
  {
    value: "monthly",
    get label() {
      return localize("每月", "Monthly");
    },
  },
  {
    value: "interval",
    get label() {
      return localize("固定间隔", "At fixed intervals");
    },
  },
  {
    value: "once",
    get label() {
      return localize("仅一次", "Once");
    },
  },
];
const scheduleText = (task: RemoteSchedule) =>
  `${frequencies.find((f) => f.value === task.frequency)?.label || ""}${task.frequency === "interval" ? localize(" · {1} 分钟", " · {1} min", task.intervalMinutes) : ` · ${task.time}`}`;
export type TaskCenterTarget =
  { kind: "task"; item?: TaskInboxItem } | { kind: "schedule"; item?: RemoteSchedule };
type ScheduleRunsPage = {
  items: RemoteSchedule["runs"];
  total: number;
  viewRevision?: string;
};

async function readTask(deviceId: string, id: string) {
  const item = await connection.requestToDevice<TaskInboxItem>(deviceId, "task_inbox_get", { id });
  if (item?.id !== id || typeof item.title !== "string" || !item.title.trim() || !item.source)
    throw Error(
      localize("电脑未返回这项任务的详情。", "The computer did not return details for this task."),
    );
  return item;
}

async function readSchedule(deviceId: string, id: string) {
  const item = await connection.requestToDevice<RemoteSchedule>(deviceId, "schedule_get", { id });
  if (
    item?.id !== id ||
    typeof item.name !== "string" ||
    !item.name.trim() ||
    !Array.isArray(item.runs)
  )
    throw Error(
      localize(
        "电脑未返回这项定时任务的详情。",
        "The computer did not return details for this schedule.",
      ),
    );
  return item;
}

export async function readTaskCenterTarget(
  deviceId: string,
  kind: TaskCenterTarget["kind"],
  id?: string,
): Promise<TaskCenterTarget> {
  return kind === "task"
    ? { kind, item: id ? await readTask(deviceId, id) : undefined }
    : { kind, item: id ? await readSchedule(deviceId, id) : undefined };
}

export function TaskCenter({
  active,
  foreground,
  remote,
  devicesRestored,
  pageInset = 0,
  indicators,
  visibleTeamTasks,
  teams,
  authorized = true,
  deviceId,
  onOpenSession,
  onBack,
  onReconnect,
  onOpenTeamDiscussion,
  target,
  onTargetOpened,
}: {
  active: boolean;
  foreground: boolean;
  remote: ConnectionState;
  devicesRestored: boolean;
  pageInset?: number;
  indicators: TaskIndicators;
  visibleTeamTasks?: ReadonlySet<string>;
  teams?: readonly CollaborationTeam[];
  authorized?: boolean;
  deviceId: string;
  onOpenSession: (id: string) => void;
  onBack: () => void;
  onReconnect: () => void;
  onOpenTeamDiscussion: (teamId: string, messageId: string) => void;
  target?: TaskCenterTarget;
  onTargetOpened?: () => void;
}) {
  const { snapshot, connectionEpoch, snapshotReady, taskCenterBootstrap } = remote;
  const connected = remote.status === "connected";
  const { colors } = useMobileTheme();
  const s = useStyles();
  const inset = useSafeAreaInsets();
  const [section, setSection] = useState<"inbox" | "schedules" | "teams">("inbox"),
    [state, setState] = useState<TaskFilter>("all");
  const [visibleCount, setVisibleCount] = useState(30);
  const [managedTask, setManagedTask] = useState<TaskInboxItem>();
  const [personalAssignment, setPersonalAssignment] = useState<TaskInboxItem>();
  const [confirmation, setConfirmation] = useState<{
    item: TaskInboxItem;
    action: "stop" | "archive";
    title: string;
  }>();
  const [reviewTask, setReviewTask] = useState<TaskInboxItem>();
  const submittingRecordedReview = reviewTask?.recordedStage === "running";
  const [reviewNote, setReviewNote] = useState("");
  const [inbox, setInbox] = useState<TaskInboxPage>();
  const [scheduleList, setScheduleList] = useState<ScheduleList>();
  const page = inbox ?? noPage;
  const schedules = scheduleList?.items ?? [];
  const scheduleTotal = scheduleList?.total ?? 0;
  const [item, setItem] = useState<TaskInboxItem>(),
    [draft, setDraft] = useState<TaskInboxDraft>(),
    [schedule, setSchedule] = useState<RemoteSchedule>(),
    [plan, setPlan] = useState<ScheduleSettings & { revision?: string }>();
  const [schedulePage, setSchedulePage] = useState<"edit" | "runs">("edit");
  const [runs, setRuns] = useState<RemoteSchedule["runs"]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [runsRevision, setRunsRevision] = useState<string>();
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsLoadingMore, setRunsLoadingMore] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const [choice, setChoice] = useState<Choice>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [toast, setToast] = useState(""),
    [undo, setUndo] = useState<TaskInboxItem>();
  const [loadingMoreSchedules, setLoadingMoreSchedules] = useState(false),
    [settings, setSettings] = useState(false),
    [evidence, setEvidence] = useState(false),
    [query, setQuery] = useState(""),
    [deleteConfirm, setDeleteConfirm] = useState(false);
  const [listErrors, setListErrors] = useState<Partial<Record<ListSection, string>>>({});
  const [guide, setGuide] = useState(false);
  const [result, setResult] = useState<{
    title: string;
    text: string;
    files: { name: string; path: string }[];
    sessionId: string;
    nextOffset: number | null;
    runId: string;
  }>();
  const mounted = useRef(true),
    lock = useRef(false),
    runsRead = useRef<{ extend: boolean } | undefined>(undefined),
    toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingLists = useRef<Partial<Record<ListSection, ListRead>>>({});
  const showToast = useCallback((message: string) => {
    if (!message) return;
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = setTimeout(() => {
      if (mounted.current) setToast("");
    }, 2600);
  }, []);
  const creationKey = useRef(Crypto.randomUUID()),
    planCreationKey = useRef(Crypto.randomUUID());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pendingLists.current = {};
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);
  const currentSupport = taskCenterSupport(remote);
  const supported = currentSupport ?? snapshot.capabilities?.includes("task_center");
  const canRead = authorized && currentSupport === true;
  const waitingForSnapshot = connected && currentSupport === undefined;
  const [snapshotTimedOut, setSnapshotTimedOut] = useState(false);
  useEffect(() => {
    setSnapshotTimedOut(false);
    if (!active || !foreground || !waitingForSnapshot) return;
    const timer = setTimeout(() => setSnapshotTimedOut(true), 10_000);
    return () => clearTimeout(timer);
  }, [active, foreground, waitingForSnapshot, connectionEpoch]);
  const cachedList = section === "inbox" ? inbox : scheduleList;
  const listErrorMessage = section === "teams" ? undefined : listErrors[section];
  const displayedError = error || listErrorMessage;
  const loading =
    section !== "teams" &&
    active &&
    foreground &&
    canRead &&
    ((section === "schedules" && loadingMoreSchedules) || (!cachedList && !displayedError));
  const snapshotTeamsEnabled =
    snapshot.capabilities?.includes(memberTeamTasksCapability) === true &&
    snapshot.teamCollaborationEnabled === true;
  const teamsEnabled =
    !snapshotReady && taskCenterBootstrap ? taskCenterBootstrap.teamsEnabled : snapshotTeamsEnabled;
  useEffect(() => {
    if (teamsEnabled && authorized) return;
    setSection((current) => (current === "teams" ? "inbox" : current));
    setPersonalAssignment(undefined);
  }, [teamsEnabled, authorized]);
  const request = <T,>(method: string, args: Record<string, unknown> = {}) =>
    connection.requestToDevice<T>(deviceId, method, args);
  const refreshSchedule = async (entry: RemoteSchedule) => {
    const next = await readSchedule(deviceId, entry.id);
    if (mounted.current)
      setSchedule((current) =>
        current?.id === entry.id && current.revision === entry.revision ? next : current,
      );
  };
  const listVersion = JSON.stringify([
    connectionEpoch,
    snapshot.taskCenterVersion,
    snapshot.taskInboxCounts?.pending,
    snapshot.taskInboxCounts?.started,
    snapshot.taskInboxCounts?.dismissed,
    snapshot.scheduleCount,
  ]);
  const load = (append = false, force = false) => {
    if (!canRead || section === "teams") return;
    const pending = pendingLists.current[section];
    if (!force && pending?.version === listVersion && (!append || pending.append))
      return pending.promise;
    const ownsRead = () =>
      pendingLists.current[section] === read &&
      connection.state.activeDeviceId === deviceId &&
      connection.state.connectionEpoch === connectionEpoch &&
      taskCenterSupport(connection.state) === true;
    const clearListError = () =>
      setListErrors((current) =>
        current[section] ? { ...current, [section]: undefined } : current,
      );
    const extending = append || pending?.append === true;
    if (section === "schedules") setLoadingMoreSchedules(extending);
    clearListError();
    const promise = Promise.resolve().then(async () => {
      try {
        if (!ownsRead()) return;
        if (section === "inbox") {
          // Filters and counts need the complete inbox, including legacy task states.
          const items = new Map<string, TaskInboxItem>();
          let offset = 0;
          let next: TaskInboxPage;
          do {
            next = await request<TaskInboxPage>("task_inbox_list", { offset });
            if (!ownsRead()) return;
            for (const entry of next.items) items.set(entry.id, entry);
            offset += next.items.length;
          } while (next.items.length && offset < next.total);
          setInbox({ ...next, items: [...items.values()], total: items.size });
        } else {
          // Refresh the whole visible window so insertions or deletions cannot shift page offsets.
          const limit = schedules.length + (extending ? 1 : 0);
          const items = new Map<string, RemoteSchedule>();
          let offset = 0;
          let next: ScheduleList;
          do {
            next = await request<ScheduleList>("schedule_list", { offset });
            if (!ownsRead()) return;
            for (const entry of next.items) items.set(entry.id, entry);
            offset += next.items.length;
          } while (next.items.length && offset < next.total && offset < limit);
          setScheduleList({ items: [...items.values()], total: next.total });
        }
      } catch (e) {
        if (ownsRead() && (!cachedList || extending || force))
          setListErrors((current) => ({ ...current, [section]: (e as Error).message }));
      } finally {
        if (pendingLists.current[section] === read) {
          delete pendingLists.current[section];
          if (section === "schedules") setLoadingMoreSchedules(false);
        }
      }
    });
    const read = { version: listVersion, append: extending, promise };
    pendingLists.current[section] = read;
    return promise;
  };
  const loadRuns = async (reset: boolean, background = false) => {
    if (!schedule || !connected || !authorized) return;
    if (!reset && (runsRead.current || runs.length >= runsTotal)) return;
    const read = { extend: !reset || (background && runsRead.current?.extend === true) };
    const limit = !reset || background ? runs.length + Number(read.extend) : 0;
    runsRead.current = read;
    const ownsRead = () =>
      mounted.current &&
      runsRead.current === read &&
      connection.state.activeDeviceId === deviceId &&
      connection.state.connectionEpoch === connectionEpoch &&
      connection.state.authorization !== "revoked";
    const fetchPage = (offset: number) =>
      request<ScheduleRunsPage>("schedule_runs", { id: schedule.id, offset });
    if (reset) setRunsLoading(!background || !runs.length);
    setRunsLoadingMore(read.extend);
    try {
      let previous = reset ? [] : runs;
      let next = await fetchPage(previous.length);
      if (!ownsRead()) return;
      if (!reset && runsRevision && next.viewRevision && next.viewRevision !== runsRevision) {
        previous = [];
        next = await fetchPage(0);
      }
      const revision = next.viewRevision;
      const items = new Map(previous.map((run) => [run.id, run]));
      let offset = previous.length;
      for (;;) {
        if (!ownsRead()) return;
        if (revision && next.viewRevision && revision !== next.viewRevision)
          throw Error(localize("执行记录已更新，请刷新。", "The run history changed. Refresh it."));
        for (const run of next.items) items.set(run.id, run);
        offset += next.items.length;
        if (!next.items.length || offset >= Math.min(next.total, limit)) break;
        next = await fetchPage(offset);
      }
      setRuns([...items.values()]);
      setRunsTotal(next.total);
      setRunsRevision(revision);
    } catch (e) {
      if (ownsRead() && (!background || !runs.length)) setError((e as Error).message);
    } finally {
      if (mounted.current && runsRead.current === read) {
        runsRead.current = undefined;
        setRunsLoading(false);
        setRunsLoadingMore(false);
      }
    }
  };
  const clearRuns = useCallback((total = 0) => {
    runsRead.current = undefined;
    setRuns([]);
    setRunsTotal(total);
    setRunsRevision(undefined);
    setRunsLoading(false);
    setRunsLoadingMore(false);
  }, []);
  const openScheduleRuns = () => {
    if (!schedule) return;
    setSchedulePage("runs");
    clearRuns(schedule.runsTotal ?? schedule.runs.length);
    setError("");
    setNotice("");
    void loadRuns(true);
  };
  useEffect(() => {
    if (active && foreground) void load();
  }, [active, foreground, canRead, section, listVersion]);
  useEffect(() => {
    if (!active || !foreground || !canRead) return;
    if (schedule) void refreshSchedule(schedule).catch(() => {});
    if (schedule && schedulePage === "runs") void loadRuns(true, true);
    if (item)
      void readTask(deviceId, item.id)
        .then((next) => {
          if (mounted.current)
            setItem((current) =>
              current?.id === next.id && current.revision <= next.revision ? next : current,
            );
        })
        .catch(() => {});
  }, [active, foreground, canRead, connectionEpoch, snapshot.taskCenterVersion]);
  const perform = async (fn: () => Promise<void>, refresh = true) => {
    if (lock.current || !connected || !authorized) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
      if (refresh && mounted.current) await load(false, true);
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const taskDraft = (entry?: TaskInboxItem): TaskInboxDraft => ({
    automation: entry?.automation,
    title: entry?.title || "",
    instruction: entry?.instruction || "",
    note: entry?.note || "",
    workspaceId: entry?.workspaceId || "",
    workspaceIds: entry?.workspaceIds ? [...entry.workspaceIds] : undefined,
    workspaceMode: entry?.workspaceMode,
    workspacePath: entry?.workspacePath,
    agentId: entry?.agentId || snapshot.agents[0]?.id || "",
    profileId: entry?.profileId || "",
    nativeModel: entry?.nativeModel,
    reasoningEffort: entry?.reasoningEffort,
    mentionIds: entry?.mentionIds,
    attachments: entry?.attachments,
    permissionMode: entry
      ? entry.permissionMode || "ask"
      : snapshot.capabilities?.includes("task_default_permission_v1")
        ? "default"
        : "ask",
    parameters: { ...entry?.parameters },
  });
  const canViewTask = (entry?: TaskInboxItem, fromTeam = false) => {
    const shared = entry && inboxCollaborationTaskId(entry);
    return (
      shared === undefined ||
      visibleTeamTasks?.has(shared) === true ||
      (fromTeam &&
        teamsEnabled &&
        authorized &&
        !snapshot.capabilities?.includes(teamWorkspaceCapability))
    );
  };
  const showTarget = (entry: TaskCenterTarget, fromTeam = false) => {
    const task = entry.kind === "task" ? entry.item : undefined;
    if (!canViewTask(task, fromTeam)) return;
    if (task) indicators.markViewed(indicators.task(task));
    const plan = entry.kind === "schedule" ? entry.item : undefined;
    setSection(fromTeam ? "teams" : entry.kind === "task" ? "inbox" : "schedules");
    setItem(task);
    setDraft(task ? taskDraft(task) : undefined);
    setSchedule(plan);
    setPlan(plan);
    setSchedulePage("edit");
    clearRuns();
    setEvidence(false);
    setDeleteConfirm(false);
    setSettings(false);
    setNotice("");
  };
  const openTask = (entry: TaskInboxItem) =>
    perform(async () => {
      const item = await readTask(deviceId, entry.id);
      if (mounted.current) showTarget({ kind: "task", item });
    });
  const canAssignPersonal = (entry: TaskInboxItem) =>
    teamsEnabled &&
    entry.source.kind !== "team" &&
    entry.state !== "dismissed" &&
    !taskArchived(entry) &&
    taskInboxStage(entry) !== "done";
  const assignPersonal = (entry: TaskInboxItem) =>
    perform(async () => {
      const current = await readTask(deviceId, entry.id);
      if (!mounted.current || !canAssignPersonal(current)) return;
      setManagedTask(undefined);
      setItem(undefined);
      setDraft(undefined);
      setPersonalAssignment(current);
      setSection("teams");
    }, false);
  const openSchedule = (entry: RemoteSchedule) =>
    perform(async () => {
      const item = await readSchedule(deviceId, entry.id);
      if (mounted.current) showTarget({ kind: "schedule", item });
    });
  useLayoutEffect(() => {
    if (!active || !target || !authorized || !supported) return;
    setGuide(false);
    setResult(undefined);
    setError("");
    showTarget(target);
    onTargetOpened?.();
  }, [active, target, authorized, supported]);
  const showItem = canViewTask(item, section === "teams");
  const showManagedTask = canViewTask(managedTask);
  const showConfirmation = canViewTask(confirmation?.item);
  const showReviewTask = canViewTask(reviewTask);
  const showUndo = canViewTask(undo);
  useLayoutEffect(() => {
    if (!showItem) {
      setItem(undefined);
      setDraft(undefined);
      setEvidence(false);
      setNotice("");
    }
    if (!showManagedTask) setManagedTask(undefined);
    if (!showConfirmation) setConfirmation(undefined);
    if (!showReviewTask) setReviewTask(undefined);
    if (!showUndo) setUndo(undefined);
  }, [showItem, showManagedTask, showConfirmation, showReviewTask, showUndo]);
  const taskAction = (entry: TaskInboxItem, action: string, value?: TaskInboxDraft) =>
    request<TaskInboxItem>("task_inbox_action", {
      id: entry.id,
      revision: entry.revision,
      action,
      draft: value,
    });
  const manageTask = async (
    entry: TaskInboxItem,
    action: TaskInboxAction["action"],
    note?: string,
  ) => {
    const updated = await request<TaskInboxItem>("task_inbox_action", {
      request: {
        id: entry.id,
        revision: entry.revision,
        runId: entry.runId,
        commandId: Crypto.randomUUID(),
        action,
        note,
      },
    });
    if (mounted.current) {
      setManagedTask(undefined);
      setConfirmation(undefined);
      setUndo(action === "archive" ? updated : undefined);
      if (item?.id === updated.id) {
        setItem(updated);
        setDraft(taskDraft(updated));
      }
      setNotice(
        action === "stop"
          ? localize(
              "已请求停止，等待执行电脑确认",
              "Stop requested · Waiting for the computer to confirm",
            )
          : action === "archive"
            ? localize("任务已归档", "Task archived")
            : action === "unarchive"
              ? localize("任务已恢复", "Task restored")
              : action === "accept"
                ? localize("已验收完成", "Delivery accepted")
                : localize("任务已更新", "Task updated"),
      );
    }
  };
  const start = (entry: TaskInboxItem, value?: TaskInboxDraft) =>
    perform(async () => {
      const full = value ? entry : await request<TaskInboxItem>("task_inbox_get", { id: entry.id });
      if (!mounted.current) return;
      if (!value && full.revision !== entry.revision) {
        setItem(full);
        setDraft(taskDraft(full));
        throw new Error(
          localize(
            "任务已更新，请核对最新内容后执行。",
            "The task changed. Review the latest version before running it.",
          ),
        );
      }
      const selection = value || taskDraft(full);
      const unavailable = taskModelUnavailable(selection, snapshot.agents);
      if (unavailable) {
        setItem(full);
        setDraft(selection);
        throw new Error(unavailable);
      }
      const started = await taskAction(full, "start", selection);
      if (!mounted.current) return;
      setItem(started);
      setDraft(taskDraft(started));
      setNotice(
        localize(
          "执行已发起，进入会话可查看进展。",
          "Execution started. Open the conversation to follow its progress.",
        ),
      );
    });
  const updateDraft = (key: keyof TaskInboxDraft, value: unknown) =>
    setDraft((p) => p && { ...p, [key]: value });
  const updatePlan = (key: keyof ScheduleSettings, value: unknown) =>
    setPlan((p) => p && { ...p, [key]: value });
  const choose = (
    title: string,
    value: string,
    options: Choice["options"],
    select: Choice["select"],
  ) => setChoice({ title, value, options, select });
  const workspaceOptions = [
    { value: "", label: localize("会话目录", "Conversation folder") },
    ...snapshot.workspaces.map((w) => ({ value: w.id, label: w.name })),
  ];
  const agentOptions = snapshot.agents.map((a) => ({ value: a.id, label: a.name }));
  const permissionOptions = [
    { value: "ask", label: localize("请求批准", "Ask for approval") },
    { value: "auto", label: localize("自动审批", "Auto-approve") },
    { value: "full", label: localize("完全访问", "Full access") },
  ];
  const taskPermissionOptions =
    snapshot.capabilities?.includes("task_default_permission_v1") ||
    draft?.permissionMode === "default"
      ? [
          { value: "default", label: localize("跟随默认权限", "Use default permissions") },
          ...permissionOptions,
        ]
      : permissionOptions;
  const configField = (
    label: string,
    value: string,
    options: Choice["options"],
    select: Choice["select"],
  ) => (
    <FormSelect
      label={label}
      value={
        options.find((option) => option.value === value)?.label ||
        localize("请选择", "Choose an option")
      }
      disabled={disabled}
      onPress={() => choose(label, value, options, select)}
    />
  );
  const newItem = () =>
    void perform(async () => {
      const defaults = snapshot.capabilities?.includes("task_defaults_v1")
        ? await request<TaskDefaultsSettings>("task_defaults_settings").catch(() => undefined)
        : undefined;
      if (!mounted.current) return;
      const next = taskDraft();
      if (defaults?.agentId) next.agentId = defaults.agentId;
      creationKey.current = Crypto.randomUUID();
      setItem(undefined);
      setDraft(next);
      setSettings(false);
      setNotice("");
    }, false);
  const newSchedule = () => {
    planCreationKey.current = Crypto.randomUUID();
    setSchedule(undefined);
    setSchedulePage("edit");
    clearRuns();
    setPlan({
      name: "",
      prompt: "",
      outputTarget: "result",
      workspaceId: "",
      agentId: snapshot.agents[0]?.id || "",
      profileId: "",
      permissionMode: "ask",
      frequency: "daily",
      time: "09:00",
      intervalMinutes: 60,
      weekdays: [1],
      monthDay: 1,
    });
    setNotice("");
    setSettings(false);
  };
  const saveTask = () =>
    perform(async () => {
      if (!draft) return;
      const saved = item
        ? await taskAction(item, "edit", draft)
        : await request<TaskInboxItem>("task_inbox_submit", {
            draft,
            idempotencyKey: creationKey.current,
          });
      if (!mounted.current) return;
      setItem(saved);
      setDraft(taskDraft(saved));
      setNotice(localize("任务已保存。", "Task saved."));
    });
  const savePlan = () =>
    perform(async () => {
      if (!plan) return;
      const saved = await request<RemoteSchedule>("schedule_action", {
        id: schedule?.id || planCreationKey.current,
        revision: plan.revision,
        action: schedule ? "save" : "create",
        draft: Object.fromEntries(scheduleSettingsKeys.map((key) => [key, plan[key]])),
      });
      if (!mounted.current) return;
      setSchedule(saved);
      setPlan(saved);
      setNotice(localize("定时计划已保存。", "Schedule saved."));
    });
  const planAction = (action: string) =>
    perform(async () => {
      if (!schedule) return;
      if (planConflict)
        throw new Error(
          localize(
            "计划已更新，请重新载入后操作。",
            "The schedule changed. Reload it before continuing.",
          ),
        );
      if (action !== "delete" && planChanged)
        throw new Error(localize("请先保存计划中的修改。", "Save your schedule changes first."));
      const next = await request<RemoteSchedule>("schedule_action", {
        id: schedule.id,
        revision: schedule.revision,
        action,
      });
      if (!mounted.current) return;
      if (action === "delete") {
        setSchedule(undefined);
        setPlan(undefined);
        setSchedulePage("edit");
        clearRuns();
        setNotice(localize("定时计划已删除。", "Schedule deleted."));
      } else {
        setSchedule(next);
        setPlan(next);
        setNotice(
          action === "run"
            ? localize(
                "已发起新一轮运行，可在执行记录中查看。",
                "A new run has started. Check execution history for progress.",
              )
            : localize("计划状态已更新。", "Schedule status updated."),
        );
      }
    });
  const showResult = (entry: RemoteSchedule["runs"][number], append = false) =>
    perform(async () => {
      const next = await request<{
        text: string;
        files: { name: string; path: string }[];
        nextOffset: number | null;
        sessionId: string;
      }>("schedule_result", {
        id: schedule!.id,
        runId: entry.id,
        offset: append ? result?.nextOffset : 0,
      });
      if (mounted.current)
        setResult({
          ...next,
          title: localize("{1} · 执行结果", "{1} · Execution result", date(entry.started)),
          runId: entry.id,
          text: append ? result!.text + next.text : next.text,
        });
    });
  const editable = !item || (taskCanStart(item) && item.state === "pending");
  const missing = draft
    ? taskInboxMissing(
        {
          ...draft,
          projectRequired: item?.projectRequired || false,
          requiredParameters: item?.requiredParameters || [],
        },
        localize,
      ) || taskModelUnavailable(draft, snapshot.agents)
    : "";
  const planModelError = plan ? taskModelUnavailable(plan, snapshot.agents) : "";
  const disabled = busy || !canRead;
  const creationDisabled = disabled || !snapshotReady;
  const planChanged = !!(
    schedule &&
    plan &&
    scheduleSettingsKeys.some((key) => JSON.stringify(plan[key]) !== JSON.stringify(schedule[key]))
  );
  const planConflict = !!(schedule && plan && plan.revision !== schedule.revision);
  const taskDetail = !!draft && showItem;
  const showingResult = !!result;
  const showingRuns = !!(
    supported &&
    schedule &&
    plan &&
    schedulePage === "runs" &&
    !guide &&
    !result &&
    !taskDetail
  );
  const detail = !!supported && (guide || taskDetail || !!plan || !!result);
  const title = !detail
    ? localize("任务中心", "Task Center")
    : guide
      ? localize("接入说明", "Setup guide")
      : result
        ? localize("交付结果", "Deliverables")
        : taskDetail
          ? item
            ? localize("任务详情", "Task details")
            : localize("新建任务", "New task")
          : showingRuns
            ? localize("执行记录", "Execution history")
            : schedule
              ? localize("定时计划", "Schedule")
              : localize("新建定时计划", "New schedule");
  const closeDetail = useCallback(() => {
    if (busy) return;
    if (guide) setGuide(false);
    else if (showingResult) setResult(undefined);
    else if (schedulePage === "runs") {
      setSchedulePage("edit");
      clearRuns();
      if (schedule && connected) void refreshSchedule(schedule).catch(() => {});
    } else {
      setDraft(undefined);
      setItem(undefined);
      setPlan(undefined);
      setSchedule(undefined);
      setSchedulePage("edit");
      clearRuns();
    }
    setNotice("");
    setError("");
  }, [busy, guide, showingResult, schedulePage, schedule, connected, clearRuns]);
  useBrowserOverlayBack(active && detail, closeDetail, showingResult || busy);
  useEffect(() => {
    if (!active || !detail || Platform.OS !== "android") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      closeDetail();
      return true;
    });
    return () => listener.remove();
  }, [active, detail, closeDetail]);
  const visibleItems = page.items.filter((entry) => canViewTask(entry));
  const counts = taskFilterCounts(visibleItems);
  const filtered = visibleItems.filter((entry) => taskMatches(entry, state, query));
  useEffect(() => {
    setVisibleCount(30);
  }, [state, query]);
  const teamSection = supported && teamsEnabled && authorized && section === "teams";
  const blockingListError = !teamSection && !detail && !cachedList && canRead && listErrorMessage;
  const showConnectionState = !supported || (!teamSection && !detail && !cachedList && !canRead);
  const connecting =
    !devicesRestored ||
    remote.status === "connecting" ||
    (remote.status === "waiting" && !remote.error);
  const retryConnection = deviceId ? onReconnect : undefined;
  const pageHeader = (
    <MobilePageHeader
      title={title}
      leading={{
        icon: "chevron-back",
        label: !detail
          ? localize("返回", "Back")
          : result
            ? schedulePage === "runs"
              ? localize("返回执行记录", "Back to execution history")
              : localize("返回定时计划", "Back to schedule")
            : schedulePage === "runs"
              ? localize("返回定时计划", "Back to schedule")
              : section === "teams" && taskDetail
                ? localize("返回", "Back")
                : localize("返回列表", "Back to list"),
        onPress: detail ? closeDetail : onBack,
        disabled: detail && busy,
      }}
      actions={
        showingRuns ? (
          <MobileHeaderButton
            icon="refresh-outline"
            label={localize("刷新", "Refresh")}
            disabled={disabled || runsLoading}
            onPress={() => {
              setError("");
              if (schedule) void refreshSchedule(schedule).catch(() => {});
              void loadRuns(true);
            }}
          />
        ) : detail && plan && schedule && !guide && !showingResult ? (
          <Text style={s.status}>
            {schedule.enabled ? localize("已启用", "Enabled") : localize("已暂停", "Paused")}
          </Text>
        ) : undefined
      }
    />
  );
  const sectionBar = (
    <View style={[s.sectionBar, teamsEnabled && { flexWrap: "wrap" }]}>
      <MobileTabs
        id="task-center-section"
        label={localize("任务中心分类", "Task Center sections")}
        tabs={
          [
            { value: "schedules", label: localize("定时任务", "Schedules") },
            { value: "inbox", label: localize("收件箱", "Inbox") },
            ...(teamsEnabled
              ? [{ value: "teams" as const, label: localize("团队任务", "Team tasks") }]
              : []),
          ] as const
        }
        value={section}
        onChange={(next) => {
          setSection(next);
          if (next !== "teams") setPersonalAssignment(undefined);
          setQuery("");
          setError("");
        }}
        variant="segmented"
        trackTestID="task-center-section-track"
      />
      {section !== "teams" && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("接入说明", "Setup guide")}
            onPress={() => setGuide(true)}
            style={s.iconTarget}
          >
            <Ionicons name="help-circle-outline" size={17} color={colors.secondary} />
          </Pressable>
          <Action
            title={localize("新建", "New")}
            icon="add"
            disabled={creationDisabled}
            onPress={section === "inbox" ? newItem : newSchedule}
          />
        </View>
      )}
    </View>
  );
  const notices = (
    <>
      {!connected && (
        <View style={s.notice}>
          <Ionicons name="cloud-offline-outline" size={14} color={colors.warning} />
          <Text style={s.noticeText}>
            {localize(
              "电脑已离线 · 当前内容为上次读取结果，连接后可操作",
              "Computer offline · Showing saved content. Connect to make changes.",
            )}
          </Text>
        </View>
      )}
      {!!displayedError && (
        <View accessibilityRole="alert" style={s.notice}>
          <Text style={[s.noticeText, { color: colors.danger }]}>
            {connectionMessage(displayedError)}
          </Text>
          <Action
            plain
            title={localize("刷新", "Refresh")}
            onPress={() => {
              setError("");
              if (showingRuns) void loadRuns(true);
              else void load(false, true);
            }}
            disabled={busy}
          />
        </View>
      )}
      {!!notice && (
        <View accessibilityLiveRegion="polite" style={s.notice}>
          <Text style={s.noticeText}>{notice}</Text>
          {showUndo && undo && (
            <Action
              plain
              title={localize("撤销", "Undo")}
              disabled={disabled}
              onPress={() =>
                void perform(async () => {
                  if (undo.state === "dismissed") await taskAction(undo, "restore");
                  else await manageTask(undo, "unarchive");
                  if (mounted.current) {
                    setUndo(undefined);
                    setNotice(localize("任务已恢复。", "Task restored."));
                    setState("all");
                  }
                })
              }
            />
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("关闭提示", "Dismiss")}
            onPress={() => setNotice("")}
            style={s.iconTarget}
          >
            <Ionicons name="close" size={15} color={colors.secondary} />
          </Pressable>
        </View>
      )}
    </>
  );
  return (
    <View style={s.root}>
      {teamSection && (
        <View style={detail ? s.hidden : s.teamPage}>
          <MemberTeamTasks
            deviceId={deviceId}
            connected={canRead}
            visible={active && foreground && !detail}
            deliveryAvailable={
              snapshot.capabilities?.includes(memberTeamDeliveryCapability) === true
            }
            version={
              snapshotReady ? snapshot.teamCollaborationVersion : taskCenterBootstrap?.teamVersion
            }
            pageInset={pageInset}
            teams={teams}
            personalTask={personalAssignment}
            clearPersonalTask={() => setPersonalAssignment(undefined)}
            listHeader={
              <>
                {pageHeader}
                {sectionBar}
              </>
            }
            notices={notices}
            openDiscussion={onOpenTeamDiscussion}
            openExecution={async (id) => {
              const next = await readTask(deviceId, id);
              if (mounted.current) showTarget({ kind: "task", item: next }, true);
            }}
          />
        </View>
      )}
      {(!teamSection || detail) && pageHeader}
      {showConnectionState &&
        (snapshotTimedOut && waitingForSnapshot ? (
          <TaskLoadError message="电脑响应超时，请重试" retry={onReconnect} />
        ) : waitingForSnapshot || connecting ? (
          <TaskLoadState
            kind="loading"
            title={
              waitingForSnapshot
                ? localize("正在读取任务中心", "Reading Task Center")
                : localize("正在连接电脑", "Connecting to the computer")
            }
          />
        ) : currentSupport === false ? (
          <TaskLoadState
            kind="update"
            title={localize("请更新电脑端 Lumo", "Update Lumo on your computer")}
            description={localize(
              "当前电脑尚未提供任务收件箱和定时任务管理。",
              "This computer does not support Task Inbox or schedule management.",
            )}
          />
        ) : (
          <TaskLoadState
            kind="connection"
            title={localize("连接电脑，查看任务中心", "Connect a computer to use Task Center")}
            description={localize(
              "任务保存在执行电脑上，连接后即可确认、执行和清理。",
              "Tasks are stored on the computer that runs them. Connect it to review, run, or clean up tasks.",
            )}
            retry={retryConnection}
            retryLabel={localize("重新连接", "Reconnect")}
          />
        ))}
      {blockingListError && (
        <>
          {sectionBar}
          <TaskLoadError
            message={blockingListError}
            retry={() => void load(false, true)}
            disabled={busy}
          />
        </>
      )}
      {!showConnectionState && !blockingListError && supported && (!teamSection || detail) && (
        <>
          {!detail && sectionBar}
          {notices}
          <ScrollView
            ref={scrollRef}
            testID="mobile-task-list"
            style={{ flex: 1 }}
            contentContainerStyle={[s.content, detail && s.detailContent]}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={showingRuns ? 16 : undefined}
            onScroll={
              showingRuns
                ? ({ nativeEvent }) => {
                    const { layoutMeasurement, contentOffset, contentSize } = nativeEvent;
                    if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 180)
                      void loadRuns(false);
                  }
                : undefined
            }
          >
            {guide ? (
              <TaskInboxGuide />
            ) : result ? (
              <View style={s.form}>
                <Text style={s.title}>{result.title}</Text>
                <Text selectable style={s.resultText}>
                  {result.text ||
                    localize(
                      "本轮暂未产生交付正文。",
                      "There is no deliverable text for this run yet.",
                    )}
                </Text>
                {result.nextOffset !== null && (
                  <Action
                    plain
                    title={localize("继续读取", "Load more")}
                    disabled={disabled}
                    onPress={() =>
                      void showResult({ id: result.runId } as RemoteSchedule["runs"][number], true)
                    }
                  />
                )}
                {result.files.length > 0 && (
                  <View style={s.evidence}>
                    <Text style={s.label}>{localize("交付文件", "Delivery files")}</Text>
                    {result.files.map((file) => (
                      <Text key={file.path} style={s.body}>
                        {file.name}
                      </Text>
                    ))}
                    <Text style={s.description}>
                      {localize(
                        "进入执行会话可预览或分享文件。",
                        "Open the execution conversation to preview or share files.",
                      )}
                    </Text>
                  </View>
                )}
                <Action
                  title={localize("查看执行会话", "View execution conversation")}
                  icon="open-outline"
                  disabled={!connected}
                  onPress={() => onOpenSession(result.sessionId)}
                />
              </View>
            ) : draft && showItem ? (
              <View style={s.form}>
                <View style={s.taskHeading}>
                  <Text style={s.eyebrow}>
                    {item
                      ? taskSourceLabel(item.source.kind, localize)
                      : localize("手动添加", "Add manually")}
                  </Text>
                  {item && (
                    <Text style={s.status}>
                      {taskArchived(item)
                        ? localize("已归档", "Archived")
                        : taskInboxStatus(item, localize)}
                    </Text>
                  )}
                </View>
                {item && canAssignPersonal(item) && (
                  <View style={s.rowActions}>
                    <Action
                      title={localize("分派到团队", "Assign to a team")}
                      icon="people-outline"
                      disabled={disabled}
                      onPress={() => void assignPersonal(item)}
                    />
                  </View>
                )}
                {editable ? (
                  <FormInput
                    label={localize("任务名称", "Task name")}
                    value={draft.title}
                    onChangeText={(v) => updateDraft("title", v)}
                    disabled={disabled}
                    placeholder={localize("要做什么？", "What needs to be done?")}
                  />
                ) : (
                  <Text style={s.title}>{item!.title}</Text>
                )}
                {item && (
                  <View style={s.evidence}>
                    <Text style={s.label}>
                      {item.recordedStage === "running"
                        ? localize("进度依据", "Progress evidence")
                        : item.recordedStage
                          ? localize("交付依据", "Delivery evidence")
                          : localize("发现依据", "Discovery evidence")}
                    </Text>
                    <Text style={s.body}>
                      {item.recordedEvidence || item.source.evidence || item.source.name}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={localize("查看来源记录", "View source record")}
                      onPress={() => setEvidence((v) => !v)}
                      style={s.disclosure}
                    >
                      <Text style={s.description}>{localize("来源记录", "Source record")}</Text>
                      <Ionicons
                        name={evidence ? "chevron-up" : "chevron-down"}
                        size={12}
                        color={colors.muted}
                      />
                    </Pressable>
                    {evidence && (
                      <View style={{ gap: 8 }}>
                        <Text selectable style={s.description}>
                          {item.source.name} · {date(item.createdAt)}
                          {localize("\n事件：{1}", "\nEvent: {1}", item.source.eventId)}
                        </Text>
                        {item.original?.instruction && (
                          <Text selectable style={s.body}>
                            {localize("原始任务：", "Original task:")}
                            {item.original.instruction}
                          </Text>
                        )}
                        {item.source.sessionId && (
                          <Action
                            plain
                            title={localize("查看来源会话", "View source conversation")}
                            disabled={!connected}
                            onPress={() => onOpenSession(item.source.sessionId!)}
                          />
                        )}
                      </View>
                    )}
                  </View>
                )}
                {editable ? (
                  <>
                    <FormInput
                      label={localize("任务说明", "Instructions")}
                      value={draft.instruction}
                      onChangeText={(v) => updateDraft("instruction", v)}
                      multiline
                      style={s.taskInstructions}
                      disabled={disabled}
                    />
                    <FormRow>
                      {configField(
                        item?.projectRequired
                          ? localize("执行项目 · 必选", "Execution project · Required")
                          : localize("执行项目", "Execution project"),
                        draft.workspaceId,
                        item?.projectRequired
                          ? [
                              { value: "", label: localize("请选择项目", "Choose a project") },
                              ...workspaceOptions.slice(1),
                            ]
                          : workspaceOptions,
                        (v) =>
                          setDraft(
                            (current) =>
                              current && {
                                ...current,
                                workspaceId: v,
                                workspaceIds: v
                                  ? [
                                      v,
                                      ...(current.workspaceIds || []).filter(
                                        (id) => id !== v && id !== current.workspaceId,
                                      ),
                                    ]
                                  : [],
                              },
                          ),
                      )}
                      {configField(
                        localize("执行器", "Executor"),
                        draft.agentId,
                        agentOptions,
                        (agentId) =>
                          setDraft(
                            (current) =>
                              current && { ...current, ...taskAgentPatch(current, agentId) },
                          ),
                      )}
                    </FormRow>
                    <TaskModelSettings
                      value={draft}
                      agents={snapshot.agents}
                      deviceId={deviceId}
                      connected={connected}
                      authorized={authorized}
                      disabled={disabled}
                      onChange={(patch) =>
                        setDraft((current) => current && { ...current, ...patch })
                      }
                    />
                    <FormInput
                      label={localize("补充说明", "Additional instructions")}
                      value={draft.note}
                      onChangeText={(v) => updateDraft("note", v)}
                      multiline
                      optional
                      disabled={disabled}
                      placeholder={localize(
                        "补充范围、验收要求或注意事项…",
                        "Scope, criteria, or notes…",
                      )}
                    />
                    {[
                      ...new Set([
                        ...(item?.requiredParameters || []),
                        ...Object.keys(draft.parameters),
                      ]),
                    ].map((key) => (
                      <FormInput
                        key={key}
                        label={key}
                        value={draft.parameters[key] || ""}
                        onChangeText={(v) =>
                          updateDraft("parameters", { ...draft.parameters, [key]: v })
                        }
                        disabled={disabled}
                      />
                    ))}
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={localize("执行设置", "Execution settings")}
                      accessibilityState={{ expanded: settings }}
                      onPress={() => setSettings((v) => !v)}
                      style={s.settings}
                    >
                      <Text style={s.description}>
                        {localize("执行设置", "Execution settings")}
                      </Text>
                      <Text style={s.description}>
                        {taskPermissionOptions.find((p) => p.value === draft.permissionMode)?.label}{" "}
                        <Ionicons
                          name={settings ? "chevron-up" : "chevron-down"}
                          size={12}
                          color={colors.muted}
                        />
                      </Text>
                    </Pressable>
                    {settings &&
                      configField(
                        localize("操作权限", "Permissions"),
                        draft.permissionMode,
                        taskPermissionOptions,
                        (v) => updateDraft("permissionMode", v),
                      )}
                  </>
                ) : (
                  <>
                    <Text selectable style={s.resultText}>
                      {item!.instruction}
                      {item!.note
                        ? localize(
                            "\n\n补充要求：{1}",
                            "\n\nAdditional instructions: {1}",
                            taskInboxNoteText(item!.note),
                          )
                        : ""}
                    </Text>
                    {item?.state === "dismissed" ? (
                      <Action
                        plain
                        title={localize("恢复任务", "Restore task")}
                        icon="refresh-outline"
                        disabled={disabled}
                        onPress={() =>
                          void perform(async () => {
                            const restored = await taskAction(item, "restore");
                            if (mounted.current) {
                              setItem(restored);
                              setDraft(taskDraft(restored));
                              setState("all");
                            }
                          })
                        }
                      />
                    ) : item && taskArchived(item) ? (
                      <Action
                        plain
                        title={localize("恢复任务", "Restore task")}
                        icon="refresh-outline"
                        disabled={disabled}
                        onPress={() => void perform(() => manageTask(item, "unarchive"))}
                      />
                    ) : (
                      <View style={s.rowActions}>
                        {item?.executionSessionMissing && taskCanStart(item) && (
                          <Action
                            title={localize("重新创建会话并执行", "Create conversation and resume")}
                            icon="play-outline"
                            disabled={disabled}
                            onPress={() => void start(item)}
                          />
                        )}
                        {item?.sessionId && !item.executionSessionMissing && (
                          <Action
                            title={localize("查看执行会话", "View execution conversation")}
                            icon="open-outline"
                            disabled={disabled}
                            onPress={() => onOpenSession(item!.sessionId!)}
                          />
                        )}
                        <Action
                          plain
                          title={localize("管理任务", "Manage task")}
                          disabled={disabled}
                          onPress={() => setManagedTask(item)}
                        />
                      </View>
                    )}
                  </>
                )}
              </View>
            ) : showingRuns ? (
              <View style={s.form}>
                <Text style={s.description}>
                  {runsTotal
                    ? localize(
                        "共 {1} 条执行记录，向下滚动加载更多。",
                        "{1} runs. Scroll down to load more.",
                        runsTotal,
                      )
                    : localize("暂无执行记录", "No execution history yet")}
                </Text>
                {!runs.length && !runsLoading && (
                  <Text style={s.description}>
                    {localize("尚未运行，下一次：", "No previous runs. Next:")}
                    {date(schedule!.nextRun)}
                  </Text>
                )}
                {runs.map((run) => (
                  <View key={run.id} style={s.runRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.body}>{date(run.started)}</Text>
                      <Text style={s.description}>
                        {(
                          {
                            thinking: localize("执行中", "Running"),
                            completed: localize("已完成", "Completed"),
                            approval: localize("等待审批", "Awaiting approval"),
                            error: localize("执行失败", "Execution failed"),
                            cancelled: localize("已停止", "Stopped"),
                            idle: localize("待执行", "Ready to run"),
                          } as Record<string, string>
                        )[run.status] || run.status}
                        {run.dispatchState === "unknown"
                          ? localize(" · 发起结果待核对", " · Run unconfirmed")
                          : ""}
                      </Text>
                    </View>
                    <Action
                      plain
                      title={localize("查看交付", "View deliverables")}
                      icon="document-text-outline"
                      disabled={disabled}
                      onPress={() => void showResult(run)}
                    />
                  </View>
                ))}
                {runsLoading && <ActivityIndicator color={colors.muted} style={{ padding: 16 }} />}
                {runsLoadingMore && (
                  <ActivityIndicator color={colors.muted} style={{ padding: 8 }} />
                )}
                {!!runs.length && runs.length < runsTotal && !runsLoadingMore && (
                  <Text style={s.description}>
                    {localize("继续向下滚动加载更多", "Scroll down to load more")}
                  </Text>
                )}
              </View>
            ) : plan ? (
              <View style={s.form}>
                {planConflict ? (
                  <View style={{ gap: 4 }}>
                    <Text style={s.description}>
                      {localize(
                        "电脑上的计划已更新，当前草稿已保留。重新载入将使用电脑上的最新计划。",
                        "The schedule on the computer changed. Your draft is still here. Reload to use the latest version from the computer.",
                      )}
                    </Text>
                    <Action
                      plain
                      title={localize("重新载入计划", "Reload schedule")}
                      icon="refresh-outline"
                      disabled={disabled}
                      onPress={() => void openSchedule(schedule!)}
                    />
                  </View>
                ) : planChanged ? (
                  <Text style={s.description}>
                    {localize(
                      "有未保存的修改，请先保存再运行或启停计划。",
                      "Save your changes before running, enabling, or pausing the schedule.",
                    )}
                  </Text>
                ) : null}
                <FormInput
                  label={localize("计划名称", "Schedule name")}
                  value={plan.name}
                  onChangeText={(v) => updatePlan("name", v)}
                  disabled={disabled}
                />
                <FormInput
                  label={localize("任务指令", "Task instructions")}
                  value={plan.prompt}
                  onChangeText={(v) => updatePlan("prompt", v)}
                  multiline
                  disabled={disabled}
                />
                <FormRow>
                  {configField(
                    localize("执行项目", "Execution project"),
                    plan.workspaceId,
                    workspaceOptions,
                    (v) => updatePlan("workspaceId", v),
                  )}
                  {configField(
                    localize("执行器", "Executor"),
                    plan.agentId,
                    agentOptions,
                    (agentId) =>
                      setPlan(
                        (current) => current && { ...current, ...taskAgentPatch(current, agentId) },
                      ),
                  )}
                </FormRow>
                <TaskModelSettings
                  value={plan}
                  agents={snapshot.agents}
                  deviceId={deviceId}
                  connected={connected}
                  authorized={authorized}
                  disabled={disabled}
                  onChange={(patch) => setPlan((current) => current && { ...current, ...patch })}
                />
                {!!planModelError && <Text style={s.description}>{planModelError}</Text>}
                <FormRow>
                  {configField(
                    localize("执行频率", "Frequency"),
                    plan.frequency,
                    frequencies,
                    (v) => {
                      updatePlan("frequency", v);
                      updatePlan(
                        "time",
                        v === "once"
                          ? new Date(Date.now() + 3600000).toLocaleString("sv-SE").slice(0, 16)
                          : "09:00",
                      );
                    },
                  )}
                  {plan.frequency === "interval" ? (
                    <FormInput
                      label={localize("间隔分钟", "Interval in minutes")}
                      value={String(plan.intervalMinutes)}
                      onChangeText={(v) => updatePlan("intervalMinutes", Number(v))}
                      keyboardType="number-pad"
                      disabled={disabled}
                    />
                  ) : (
                    <FormInput
                      label={
                        plan.frequency === "once"
                          ? localize("日期与时间", "Date and time")
                          : localize("执行时间", "Run time")
                      }
                      value={plan.time}
                      onChangeText={(v) => updatePlan("time", v)}
                      disabled={disabled}
                      placeholder={plan.frequency === "once" ? "2026-12-14 09:00" : "09:00"}
                    />
                  )}
                </FormRow>
                {plan.frequency === "weekly" && (
                  <FormField label={localize("执行日期", "Days to run")}>
                    <View style={s.days}>
                      {[
                        localize("日", "Sun"),
                        localize("一", "Mon"),
                        localize("二", "Tue"),
                        localize("三", "Wed"),
                        localize("四", "Thu"),
                        localize("五", "Fri"),
                        localize("六", "Sat"),
                      ].map((day, index) => (
                        <ChoiceChip
                          key={day}
                          label={day}
                          role="checkbox"
                          accessibilityLabel={localize("星期{1}", "{1}", day)}
                          selected={plan.weekdays?.includes(index)}
                          disabled={disabled}
                          onPress={() =>
                            updatePlan(
                              "weekdays",
                              plan.weekdays?.includes(index)
                                ? plan.weekdays.filter((v) => v !== index)
                                : [...(plan.weekdays || []), index],
                            )
                          }
                          style={s.day}
                        />
                      ))}
                    </View>
                  </FormField>
                )}
                {plan.frequency === "monthly" && (
                  <FormInput
                    label={localize("每月几日", "Day of the month")}
                    value={String(plan.monthDay || 1)}
                    onChangeText={(v) => updatePlan("monthDay", Number(v))}
                    keyboardType="number-pad"
                    disabled={disabled}
                  />
                )}
                {configField(
                  localize("操作权限", "Permissions"),
                  plan.permissionMode,
                  permissionOptions,
                  (v) => updatePlan("permissionMode", v),
                )}
                {!!plan.exclusions?.length && (
                  <View style={s.blackoutPeriods}>
                    <Text style={s.label}>
                      {localize("禁用时间 ·", "Blackout periods ·")} {plan.exclusions.length}{" "}
                      {localize("条规则", "rules")}
                    </Text>
                    {plan.exclusions.map((rule, index) => (
                      <Text key={index} style={s.description}>
                        {scheduleExclusionText(rule, localize)}
                      </Text>
                    ))}
                    <Text style={s.description}>
                      {localize(
                        "命中时跳过自动执行，不补跑。规则保留原设置，可在电脑端管理。",
                        "Matching runs are skipped and are not made up later. The current rules are retained and can be managed on your computer.",
                      )}
                    </Text>
                  </View>
                )}
                {configField(
                  localize("输出目标", "Output destination"),
                  plan.outputTarget || "result",
                  [
                    { value: "result", label: localize("执行结果", "Execution result") },
                    { value: "task-inbox", label: localize("任务收件箱", "Task Inbox") },
                  ],
                  (v) => updatePlan("outputTarget", v),
                )}
                <Text style={s.description}>
                  {plan.outputTarget === "task-inbox"
                    ? localize(
                        "执行器将检查发现的可执行工作逐项提交到收件箱。开启自动调度后，待执行任务会自动启动。原始结果保留在执行记录中。",
                        "The Executor submits actionable findings to Task Inbox individually. Turning on auto-dispatch starts ready tasks automatically. The original result stays in execution history.",
                      )
                    : localize(
                        "将本轮答复和文件保留在执行记录中。",
                        "Keep this round's response and files in execution history.",
                      )}
                </Text>
                <Text style={s.description}>
                  {localize(
                    "时间按执行电脑的时区运行。通知渠道和知识引用保留原设置，可在电脑端管理。",
                    "The schedule follows the execution computer's time zone. Manage notification channels and knowledge references on your computer.",
                  )}
                </Text>
                {schedule && (
                  <>
                    <View style={s.planActions}>
                      <Action
                        plain
                        title={
                          schedule.enabled
                            ? localize("暂停计划", "Pause schedule")
                            : localize("启用计划", "Enable schedule")
                        }
                        icon={schedule.enabled ? "pause-outline" : "play-outline"}
                        disabled={
                          disabled ||
                          planChanged ||
                          planConflict ||
                          (!schedule.enabled && !!planModelError)
                        }
                        onPress={() => void planAction("toggle")}
                      />
                      <Action
                        plain
                        title={localize("立即运行", "Run now")}
                        icon="play-outline"
                        disabled={
                          disabled ||
                          schedule.busy ||
                          planChanged ||
                          planConflict ||
                          !!planModelError
                        }
                        onPress={() => void planAction("run")}
                      />
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={localize(
                        "查看执行记录：{1} 条",
                        "View execution history: {1} runs",
                        schedule.runsTotal ?? schedule.runs.length,
                      )}
                      disabled={disabled}
                      onPress={openScheduleRuns}
                      style={s.historyLink}
                    >
                      <View style={s.historyLinkText}>
                        <Text style={s.label}>{localize("执行记录", "Execution history")}</Text>
                        <Text style={s.description}>
                          {localize(
                            "{1} 条执行记录",
                            "{1} runs",
                            schedule.runsTotal ?? schedule.runs.length,
                          )}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={15} color={colors.muted} />
                    </Pressable>
                  </>
                )}
              </View>
            ) : section === "inbox" ? (
              <>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.stateTabs}>
                  <MobileTabs
                    id="task-center-status"
                    scrollable
                    label={localize("任务状态", "Task status")}
                    tabs={taskFilters.map(({ id, label }) => ({
                      value: id,
                      label: `${label} ${counts[id]}`,
                    }))}
                    value={state}
                    onChange={setState}
                  />
                </ScrollView>
                <View style={s.search}>
                  <SearchInput
                    value={query}
                    onChangeText={setQuery}
                    accessibilityLabel={localize("搜索任务", "Search tasks")}
                    placeholder={localize("搜索任务", "Search tasks")}
                    containerStyle={s.searchField}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={localize("刷新", "Refresh")}
                    accessibilityState={{ disabled }}
                    disabled={disabled}
                    hitSlop={6}
                    onPress={() => {
                      setError("");
                      void load();
                    }}
                    style={s.searchRefreshTarget}
                  >
                    <View style={[s.searchRefreshFace, disabled && s.searchRefreshDisabled]}>
                      <Ionicons name="refresh-outline" size={20} color={colors.secondary} />
                    </View>
                  </Pressable>
                </View>
                {filtered.slice(0, visibleCount).map((entry) => {
                  const missing = taskInboxMissing(entry, localize);
                  const modelError = taskModelUnavailable(entry, snapshot.agents);
                  const indicator = indicators.task(entry);
                  const status = taskArchived(entry)
                    ? localize("已归档", "Archived")
                    : taskInboxStatus(entry, localize);
                  return (
                    <View style={s.row} key={entry.id} testID={`task-item-${entry.id}`}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={localize(
                          "查看任务：{1}",
                          "View task: {1}",
                          entry.title,
                        )}
                        accessibilityHint={status}
                        disabled={disabled}
                        onPress={() => void openTask(entry)}
                      >
                        <View style={s.rowHeading}>
                          <Text style={s.rowTitle}>{entry.title}</Text>
                          {indicator ? (
                            !indicators.isViewed(indicator) && (
                              <TaskIndicator kind={indicator.kind} />
                            )
                          ) : (
                            <Text
                              style={[
                                s.status,
                                entry.state === "pending" &&
                                  !entry.recordedStage &&
                                  !!(missing || modelError) && {
                                    color: colors.warning,
                                    backgroundColor: colors.canvas,
                                  },
                              ]}
                            >
                              {status}
                            </Text>
                          )}
                        </View>
                        <Text numberOfLines={1} style={s.rowDescription}>
                          {(entry.state === "pending" &&
                            !entry.recordedStage &&
                            (missing || modelError)) ||
                            entry.recordedEvidence ||
                            entry.source.evidence ||
                            entry.instruction}
                        </Text>
                        <View style={s.meta}>
                          <Ionicons
                            name={
                              entry.source.kind === "schedule"
                                ? "time-outline"
                                : "file-tray-outline"
                            }
                            size={12}
                            color={colors.muted}
                          />
                          <Text numberOfLines={1} style={[s.description, { flex: 1 }]}>
                            {taskSourceLabel(entry.source.kind, localize)} ·{" "}
                            {snapshot.workspaces.find((w) => w.id === entry.workspaceId)?.name ||
                              localize("会话目录", "Conversation folder")}
                          </Text>
                          <Text style={s.timestamp}>{date(entry.createdAt)}</Text>
                        </View>
                      </Pressable>
                      <View style={s.rowActions}>
                        {taskArchived(entry) ? (
                          <Action
                            plain
                            title={localize("恢复任务", "Restore task")}
                            icon="refresh-outline"
                            disabled={disabled}
                            onPress={() =>
                              void perform(async () => {
                                if (entry.state === "dismissed") await taskAction(entry, "restore");
                                else await manageTask(entry, "unarchive");
                                if (mounted.current)
                                  setNotice(localize("任务已恢复", "Task restored"));
                              })
                            }
                          />
                        ) : taskCanStart(entry) ? (
                          <>
                            <Action
                              plain
                              title={localize("更多", "More")}
                              icon="ellipsis-horizontal"
                              iconOnly
                              disabled={disabled}
                              onPress={() => setManagedTask(entry)}
                            />
                            <Action
                              title={
                                missing || taskInboxStage(entry) === "clarify"
                                  ? localize("补充后执行", "Add details and run")
                                  : modelError
                                    ? localize("调整后执行", "Revise and run")
                                    : entry.executionSessionMissing
                                      ? localize(
                                          "重新创建会话并执行",
                                          "Create conversation and resume",
                                        )
                                      : entry.state === "started"
                                        ? localize("继续执行", "Resume execution")
                                        : localize("执行", "Run")
                              }
                              icon={
                                missing || modelError || taskInboxStage(entry) === "clarify"
                                  ? "create-outline"
                                  : "play-outline"
                              }
                              plain={!!(missing || modelError)}
                              disabled={disabled}
                              onPress={() =>
                                missing || modelError || taskInboxStage(entry) === "clarify"
                                  ? void openTask(entry)
                                  : void start(entry)
                              }
                            />
                          </>
                        ) : (
                          <>
                            <Action
                              plain
                              title={localize("更多", "More")}
                              icon="ellipsis-horizontal"
                              iconOnly
                              disabled={disabled}
                              onPress={() => setManagedTask(entry)}
                            />
                            {entry.sessionId && !entry.executionSessionMissing && (
                              <Action
                                plain
                                title={
                                  entry.executionWaiting === "question"
                                    ? localize("回答问题", "Answer questions")
                                    : entry.executionWaiting === "permission"
                                      ? localize("处理授权", "Review authorization")
                                      : localize("查看会话", "View conversation")
                                }
                                disabled={disabled}
                                onPress={() => {
                                  indicators.markViewed(indicator);
                                  onOpenSession(entry.sessionId!);
                                }}
                              />
                            )}
                            {taskInboxStage(entry) === "review" && (
                              <Action
                                title={localize("验收完成", "Accept delivery")}
                                icon="checkmark-outline"
                                disabled={disabled}
                                onPress={() => void perform(() => manageTask(entry, "accept"))}
                              />
                            )}
                          </>
                        )}
                      </View>
                    </View>
                  );
                })}
                {!filtered.length && !loading && (
                  <MobileEmptyState
                    icon="file-tray-outline"
                    title={
                      query.trim()
                        ? localize("没有匹配的任务", "No matching tasks")
                        : state === "all"
                          ? localize("暂无任务", "No tasks yet")
                          : localize(
                              "暂无{1}任务",
                              "No tasks in “{1}”",
                              taskFilters.find((filter) => filter.id === state)?.label,
                            )
                    }
                    action={
                      query.trim() ? (
                        <Action
                          plain
                          title={localize("清除搜索", "Clear search")}
                          onPress={() => setQuery("")}
                        />
                      ) : state === "all" ? (
                        <Action
                          title={localize("新建任务", "New task")}
                          disabled={creationDisabled}
                          onPress={newItem}
                        />
                      ) : (
                        <Action
                          plain
                          title={localize("查看全部任务", "View all tasks")}
                          onPress={() => setState("all")}
                        />
                      )
                    }
                  />
                )}
                {filtered.length > visibleCount && (
                  <Action
                    plain
                    title={localize("加载更多任务", "Load more tasks")}
                    disabled={disabled}
                    onPress={() => setVisibleCount((value) => value + 30)}
                  />
                )}
              </>
            ) : (
              <>
                <View style={s.listHeader}>
                  <Text style={s.description}>
                    {localize(
                      "{1} 个计划 · 由连接的电脑调度",
                      "Schedules: {1} · Managed by the connected computer",
                      scheduleTotal,
                    )}
                  </Text>
                  <Action
                    plain
                    title={localize("刷新", "Refresh")}
                    disabled={disabled}
                    onPress={() => {
                      setError("");
                      void load();
                    }}
                  />
                </View>
                {schedules.map((entry) => (
                  <Pressable
                    key={entry.id}
                    accessibilityRole="button"
                    accessibilityLabel={localize(
                      "查看定时任务：{1}",
                      "View schedule: {1}",
                      entry.name,
                    )}
                    disabled={disabled}
                    onPress={() => void openSchedule(entry)}
                    style={s.row}
                  >
                    <View style={s.rowHeading}>
                      <Text style={s.rowTitle}>{entry.name}</Text>
                      <Text
                        style={[
                          s.status,
                          !entry.enabled && {
                            backgroundColor: colors.canvas,
                            color: colors.muted,
                          },
                        ]}
                      >
                        {entry.busy
                          ? localize("运行中", "Running")
                          : entry.enabled
                            ? localize("已启用", "Enabled")
                            : localize("已暂停", "Paused")}
                      </Text>
                    </View>
                    <Text style={s.rowDescription}>{scheduleText(entry)}</Text>
                    <View style={s.meta}>
                      <Ionicons name="time-outline" size={12} color={colors.muted} />
                      <Text style={s.description}>
                        {entry.enabled
                          ? localize("下次 {1}", "Next: {1}", date(entry.nextRun))
                          : localize("计划已暂停", "Schedule paused")}
                      </Text>
                    </View>
                  </Pressable>
                ))}
                {!schedules.length && !loading && (
                  <MobileEmptyState
                    icon="time-outline"
                    title={localize("安排下一件事", "Schedule your next task")}
                    description={localize(
                      "新建计划，让电脑按时处理重复的工作。",
                      "Create a schedule so the computer can handle recurring work.",
                    )}
                  />
                )}
                {schedules.length < scheduleTotal && (
                  <Action
                    plain
                    title={localize("加载更多计划", "Load more schedules")}
                    disabled={disabled || loading}
                    onPress={() => void load(true)}
                  />
                )}
              </>
            )}
            {loading && (
              <ActivityIndicator
                testID="mobile-task-list-loading"
                color={colors.muted}
                style={{ padding: 16 }}
              />
            )}
          </ScrollView>
          {draft && editable && (
            <MobileTaskFooter pageInset={pageInset} contentStyle={s.footer}>
              <View style={s.footerActions}>
                {item && (
                  <Action
                    plain
                    title={localize("归档", "Archive")}
                    icon="archive-outline"
                    disabled={disabled}
                    onPress={() =>
                      setConfirmation({
                        item,
                        action: "archive",
                        title: localize("归档任务", "Archive task"),
                      })
                    }
                  />
                )}
                <View style={{ flex: 1 }} />
                <Action
                  secondary
                  title={localize("保存", "Save")}
                  disabled={disabled}
                  onPress={() => {
                    if (!draft.title.trim()) {
                      showToast(missing || localize("请填写任务名称", "Enter a task name"));
                      return;
                    }
                    saveTask();
                  }}
                />
                <Action
                  title={busy ? localize("正在处理…", "Working…") : localize("开始执行", "Start")}
                  icon="play-outline"
                  disabled={disabled}
                  onPress={() => {
                    if (missing) {
                      showToast(missing);
                      return;
                    }
                    if (item) void start(item, draft);
                    else
                      void perform(async () => {
                        const created = await request<TaskInboxItem>("task_inbox_submit", {
                          draft,
                          idempotencyKey: creationKey.current,
                        });
                        if (!mounted.current) return;
                        const saved = taskDraft(created);
                        setItem(created);
                        setDraft(saved);
                        const started = await taskAction(created, "start", saved);
                        if (mounted.current) {
                          setItem(started);
                          setDraft(taskDraft(started));
                          setNotice(localize("执行已发起。", "Execution started."));
                        }
                      });
                  }}
                />
              </View>
            </MobileTaskFooter>
          )}
          {plan && !result && !showingRuns && (
            <MobileTaskFooter pageInset={pageInset} contentStyle={s.footer}>
              <View style={s.footerActions}>
                <Text style={[s.footerHint, { flex: 1 }]}>
                  {schedule
                    ? localize(
                        "下次执行 {1}",
                        "Next run: {1}",
                        schedule.enabled ? date(schedule.nextRun) : localize("已暂停", "Paused"),
                      )
                    : localize(
                        "保存后由电脑按计划执行",
                        "After you save, the computer will run this task on schedule",
                      )}
                </Text>
                {schedule && (
                  <View style={s.deleteArea}>
                    <Action
                      plain
                      title={
                        deleteConfirm
                          ? localize("确认删除计划", "Confirm schedule deletion")
                          : localize("删除计划", "Delete schedule")
                      }
                      destructive
                      disabled={disabled || schedule.busy || planConflict}
                      onPress={() =>
                        deleteConfirm ? void planAction("delete") : setDeleteConfirm(true)
                      }
                    />
                    {deleteConfirm && (
                      <Action
                        plain
                        title={localize("取消", "Cancel")}
                        onPress={() => setDeleteConfirm(false)}
                      />
                    )}
                  </View>
                )}
                <Action
                  title={
                    busy ? localize("正在处理…", "Working…") : localize("保存计划", "Save schedule")
                  }
                  disabled={
                    disabled ||
                    !plan.name.trim() ||
                    !plan.prompt.trim() ||
                    !plan.agentId ||
                    !!planModelError
                  }
                  onPress={savePlan}
                />
              </View>
            </MobileTaskFooter>
          )}
        </>
      )}
      {active && showManagedTask && managedTask && (
        <MobileActionSheet
          title={managedTask.title}
          busy={busy}
          error={error ? connectionMessage(error) : undefined}
          onClose={() => setManagedTask(undefined)}
        >
          {managedTask.sessionId && !managedTask.executionSessionMissing && (
            <MobileActionSheetItem
              label={localize("查看执行会话", "View execution conversation")}
              disabled={disabled}
              onPress={() => {
                setManagedTask(undefined);
                onOpenSession(managedTask.sessionId!);
              }}
            />
          )}
          {taskInboxStage(managedTask) === "review" && (
            <MobileActionSheetItem
              label={localize("验收完成", "Accept delivery")}
              disabled={disabled}
              onPress={() => void perform(() => manageTask(managedTask, "accept"))}
            />
          )}
          {taskInboxStage(managedTask) === "review" &&
            managedTask.executionLinked !== false &&
            managedTask.sessionId &&
            managedTask.runId &&
            !managedTask.recordedStage && (
              <MobileActionSheetItem
                label={localize("提出修改", "Request changes")}
                disabled={disabled}
                onPress={() => {
                  setReviewTask(managedTask);
                  setReviewNote("");
                  setManagedTask(undefined);
                }}
              />
            )}
          {managedTask.recordedStage === "running" && (
            <MobileActionSheetItem
              label={localize("提交审核", "Submit for review")}
              disabled={disabled}
              onPress={() => {
                setReviewTask(managedTask);
                setReviewNote("");
                setManagedTask(undefined);
              }}
            />
          )}
          {taskInboxStage(managedTask) === "running" && !managedTask.recordedStage ? (
            <MobileActionSheetItem
              label={localize("停止执行", "Stop execution")}
              danger
              disabled={disabled || !!managedTask.controlPending}
              onPress={() => {
                setConfirmation({
                  item: managedTask,
                  action: "stop",
                  title: localize("停止执行", "Stop execution"),
                });
                setManagedTask(undefined);
              }}
            />
          ) : (
            <MobileActionSheetItem
              label={localize("归档任务", "Archive task")}
              disabled={disabled}
              onPress={() => {
                setConfirmation({
                  item: managedTask,
                  action: "archive",
                  title: localize("归档任务", "Archive task"),
                });
                setManagedTask(undefined);
              }}
            />
          )}
        </MobileActionSheet>
      )}
      {active && showConfirmation && confirmation && (
        <NavigationModal
          visible
          transparent
          animationType="none"
          onRequestClose={() => !busy && setConfirmation(undefined)}
        >
          <View style={s.overlay}>
            <MobileActionSheetPanel busy={busy} onClose={() => setConfirmation(undefined)}>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={s.sheetScroll}
                contentContainerStyle={[
                  s.sheetContent,
                  {
                    paddingBottom: 16 + inset.bottom,
                    paddingLeft: 16 + inset.left,
                    paddingRight: 16 + inset.right,
                  },
                ]}
              >
                <Text accessibilityRole="header" style={s.sheetTitle}>
                  {confirmation?.title}
                </Text>
                <Text style={s.body}>{confirmation?.item.title}</Text>
                <Text style={s.description}>
                  {confirmation?.action === "stop"
                    ? localize(
                        "保留已完成的工作，收到停止回执后可继续执行",
                        "Completed work is preserved. You can continue after the computer confirms it has stopped.",
                      )
                    : localize(
                        "保留任务和成果，可从归档中恢复",
                        "The task and its results are kept. You can restore it from the archive.",
                      )}
                </Text>
                {!!error && (
                  <Text accessibilityRole="alert" style={[s.body, { color: colors.danger }]}>
                    {connectionMessage(error)}
                  </Text>
                )}
                <View style={s.footerActions}>
                  <Action
                    secondary
                    title={localize("取消", "Cancel")}
                    disabled={busy}
                    onPress={() => setConfirmation(undefined)}
                  />
                  <Action
                    title={
                      confirmation?.action === "stop"
                        ? localize("确认停止", "Confirm stop")
                        : localize("确认归档", "Confirm archive")
                    }
                    destructive={confirmation?.action === "stop"}
                    disabled={disabled}
                    onPress={() =>
                      confirmation &&
                      void perform(() => manageTask(confirmation.item, confirmation.action))
                    }
                  />
                </View>
              </ScrollView>
            </MobileActionSheetPanel>
          </View>
        </NavigationModal>
      )}
      {active && showReviewTask && reviewTask && (
        <NavigationModal
          visible
          transparent
          animationType="none"
          onRequestClose={() => !busy && setReviewTask(undefined)}
        >
          <KeyboardAvoidingView
            style={s.overlay}
            behavior={Platform.OS === "web" ? undefined : "padding"}
          >
            <MobileActionSheetPanel busy={busy} onClose={() => setReviewTask(undefined)}>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={s.sheetScroll}
                contentContainerStyle={[
                  s.sheetContent,
                  {
                    paddingBottom: 16 + inset.bottom,
                    paddingLeft: 16 + inset.left,
                    paddingRight: 16 + inset.right,
                  },
                ]}
              >
                <Text accessibilityRole="header" style={s.sheetTitle}>
                  {submittingRecordedReview
                    ? localize("提交审核", "Submit for review")
                    : localize("提出修改", "Request changes")}
                </Text>
                <Text style={s.body}>{reviewTask?.title}</Text>
                <FormInput
                  label={
                    submittingRecordedReview
                      ? localize("交付依据", "Delivery evidence")
                      : localize("修改要求", "Requested changes")
                  }
                  value={reviewNote}
                  onChangeText={setReviewNote}
                  multiline
                  disabled={disabled}
                  placeholder={
                    submittingRecordedReview
                      ? localize("填写结果说明或依据", "Describe the result or provide evidence")
                      : localize("写明需要调整的内容", "Describe what needs to change")
                  }
                />
                {!!error && (
                  <Text accessibilityRole="alert" style={[s.body, { color: colors.danger }]}>
                    {connectionMessage(error)}
                  </Text>
                )}
                <View style={s.footerActions}>
                  <Action
                    secondary
                    title={localize("取消", "Cancel")}
                    disabled={busy}
                    onPress={() => setReviewTask(undefined)}
                  />
                  <Action
                    title={
                      submittingRecordedReview
                        ? localize("提交审核", "Submit for review")
                        : localize("提交并继续执行", "Submit and resume")
                    }
                    disabled={disabled || !reviewNote.trim()}
                    onPress={() =>
                      reviewTask &&
                      void perform(async () => {
                        await manageTask(
                          reviewTask,
                          submittingRecordedReview ? "record-review" : "rework",
                          reviewNote.trim(),
                        );
                        if (mounted.current) {
                          setReviewTask(undefined);
                          setNotice(
                            submittingRecordedReview
                              ? localize("已提交审核", "Submitted for review")
                              : localize(
                                  "已提交修改，等待电脑继续执行",
                                  "Changes submitted. Waiting for the computer to resume.",
                                ),
                          );
                        }
                      })
                    }
                  />
                </View>
              </ScrollView>
            </MobileActionSheetPanel>
          </KeyboardAvoidingView>
        </NavigationModal>
      )}
      {active && choice && (
        <MobileActionSheet title={choice.title} onClose={() => setChoice(undefined)} selection>
          {choice.options.map((option) => (
            <MobileActionSheetItem
              key={option.value}
              label={option.label}
              selected={choice.value === option.value}
              onPress={() => {
                choice.select(option.value);
                setChoice(undefined);
              }}
            />
          ))}
        </MobileActionSheet>
      )}
      {!!toast && (
        <View pointerEvents="none" accessibilityLiveRegion="polite" style={s.toast}>
          <Text style={s.toastText}>{toast}</Text>
        </View>
      )}
    </View>
  );
}

const contentInset = 4;

const useStyles = createThemedStyles(({ colors, nav }) => ({
  root: { flex: 1, minHeight: 0, backgroundColor: colors.surface },
  teamPage: { flex: 1, minHeight: 0 },
  hidden: { display: "none" },
  content: { flexGrow: 1, paddingBottom: 20, paddingHorizontal: contentInset },
  sectionBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 8,
    paddingHorizontal: contentInset,
    gap: 10,
  },
  stateTabs: { flexGrow: 0 },
  search: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    paddingVertical: compactControl.inset,
  },
  searchField: { flex: 1 },
  searchRefreshTarget: {
    width: compactControl.face.minHeight,
    height: compactControl.face.minHeight,
    alignItems: "center",
    justifyContent: "center",
  },
  searchRefreshFace: {
    width: compactControl.face.minHeight,
    height: compactControl.face.minHeight,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.floatingBorder,
    backgroundColor: colors.canvas,
    borderRadius: compactControl.face.borderRadius,
  },
  searchRefreshDisabled: { opacity: 0.55 },
  row: {
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowHeading: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  rowTitle: { flex: 1, fontSize: 14, fontWeight: "500", lineHeight: 21, color: colors.text },
  status: {
    fontSize: 10,
    color: nav.accent,
    backgroundColor: nav.selected,
    paddingVertical: 3,
    paddingHorizontal: 6,
    borderRadius: 4,
    overflow: "hidden",
  },
  rowDescription: { fontSize: 12, color: colors.secondary, lineHeight: 19, marginTop: 6 },
  meta: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 9 },
  timestamp: { fontSize: 10, color: colors.muted },
  rowActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 5,
    justifyContent: "flex-end",
    marginTop: 7,
  },
  iconTarget: { minHeight: 44, minWidth: 32, alignItems: "center", justifyContent: "center" },
  detailContent: { paddingTop: 16 },
  form: { gap: 12, paddingBottom: 14 },
  taskInstructions: { minHeight: 72 },
  taskHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  eyebrow: { fontSize: 11, color: colors.muted },
  title: { fontSize: 18, fontWeight: "600", color: colors.text, lineHeight: 27 },
  label: { fontSize: 12, fontWeight: "500", color: colors.text },
  blackoutPeriods: { gap: 5 },
  evidence: { backgroundColor: colors.canvas, padding: 13, borderRadius: 8, gap: 7 },
  body: { fontSize: 12, color: colors.secondary, lineHeight: 20 },
  description: { fontSize: 11, color: colors.secondary, lineHeight: 18 },
  disclosure: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  settings: {
    minHeight: compactControl.face.minHeight,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  footer: {
    paddingTop: 10,
    paddingHorizontal: contentInset,
    paddingBottom: 3,
  },
  footerHint: { fontSize: 11, color: colors.muted, lineHeight: 18 },
  footerActions: { flexDirection: "row", flexWrap: "wrap", gap: 5, alignItems: "center" },
  toast: {
    position: "absolute",
    left: 20,
    right: 20,
    bottom: 88,
    alignItems: "center",
    zIndex: 20,
  },
  toastText: {
    maxWidth: "100%",
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: nav.separator,
    color: colors.text,
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
    overflow: "hidden",
    boxShadow: `0 4px 16px ${colors.shadow}14`,
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    backgroundColor: colors.canvas,
    paddingHorizontal: 10,
    borderRadius: 7,
    marginBottom: 10,
    marginHorizontal: contentInset,
  },
  noticeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 19,
    color: colors.secondary,
    paddingVertical: 10,
  },
  listHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  planActions: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 12,
  },
  historyLink: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingVertical: 10,
  },
  historyLinkText: { gap: 3 },
  runRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  resultText: { fontSize: 13, lineHeight: 23, color: colors.text },
  deleteArea: { flexDirection: "row", alignItems: "center", gap: 5 },
  days: { flexDirection: "row", gap: 4 },
  day: { flex: 1, paddingHorizontal: 0 },
  overlay: { flex: 1, justifyContent: "flex-end", backgroundColor: colors.softScrim },
  sheetScroll: { flexGrow: 0, flexShrink: 1 },
  sheetContent: { gap: 12, paddingTop: 4 },
  sheetTitle: { ...mobilePanelText, fontWeight: "600", color: colors.text },
}));
