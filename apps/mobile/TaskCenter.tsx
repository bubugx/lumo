import { NavigationModal } from "./NavigationModal";
import { connectionMessage, localize, mobileLanguage } from "./mobile-copy";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import * as Crypto from "expo-crypto";
import {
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
import { connection, type Snapshot } from "./connection";
import {
  Action as MobileAction,
  Pressable,
  SelectTrigger,
  ThemedTextInput,
} from "./MobileControls";
import { compactControl } from "./mobile-control-size";
import { useMobileTheme, createThemedStyles } from "./mobile-theme";
import Ionicons from "./MobileIcon";
import { TaskInboxGuide } from "./TaskInboxGuide";
import { TaskIndicator, type TaskIndicators } from "./TaskIndicator";
import { TaskModelSettings } from "./TaskModelSettings";
import { MemberTeamTasks } from "./MemberTeamTasks";
import { MobileTabs } from "./MobileTabs";
import {
  memberTeamDeliveryCapability,
  memberTeamTasksCapability,
} from "@lumo/protocol/team-collaboration";
import { taskAgentPatch, taskModelUnavailable } from "./task-model-settings";
import {
  taskArchived,
  taskCanStart,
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
function Action({
  title,
  icon,
  iconOnly,
  primary,
  disabled,
  onPress,
  danger,
}: {
  title: string;
  icon?: React.ComponentProps<typeof Ionicons>["name"];
  iconOnly?: boolean;
  primary?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <MobileAction
      title={title}
      icon={icon}
      iconOnly={iconOnly}
      disabled={disabled}
      onPress={onPress}
      destructive={danger}
      variant={primary && !danger ? "primary" : "quiet"}
    />
  );
}
function Field({
  label,
  value,
  onChange,
  multiline,
  optional,
  disabled,
  placeholder,
  numeric,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  multiline?: boolean;
  optional?: boolean;
  disabled?: boolean;
  placeholder?: string;
  numeric?: boolean;
}) {
  const s = useStyles();
  return (
    <View style={s.field}>
      <Text style={s.label}>
        {label}
        {optional && <Text style={s.muted}> {localize("· 可选", "· Optional")}</Text>}
      </Text>
      <ThemedTextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        editable={!disabled}
        placeholder={placeholder}
        keyboardType={numeric ? "number-pad" : "default"}
        style={multiline && s.textarea}
      />
    </View>
  );
}
export type TaskCenterTarget =
  { kind: "task"; item?: TaskInboxItem } | { kind: "schedule"; item?: RemoteSchedule };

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
  snapshot,
  indicators,
  connected,
  authorized = true,
  deviceId,
  onOpenSession,
  target,
  onTargetOpened,
}: {
  snapshot: Snapshot;
  indicators: TaskIndicators;
  connected: boolean;
  authorized?: boolean;
  deviceId: string;
  onOpenSession: (id: string) => void;
  target?: TaskCenterTarget;
  onTargetOpened?: () => void;
}) {
  const { colors } = useMobileTheme();
  const s = useStyles();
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
  const [page, setPage] = useState(noPage),
    [schedules, setSchedules] = useState<RemoteSchedule[]>([]),
    [scheduleTotal, setScheduleTotal] = useState(0);
  const [item, setItem] = useState<TaskInboxItem>(),
    [draft, setDraft] = useState<TaskInboxDraft>(),
    [schedule, setSchedule] = useState<RemoteSchedule>(),
    [plan, setPlan] = useState<ScheduleSettings & { revision?: string }>();
  const scrollRef = useRef<ScrollView>(null);
  const [choice, setChoice] = useState<Choice>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [undo, setUndo] = useState<TaskInboxItem>();
  const [loading, setLoading] = useState(false),
    [settings, setSettings] = useState(false),
    [evidence, setEvidence] = useState(false),
    [query, setQuery] = useState(""),
    [deleteConfirm, setDeleteConfirm] = useState(false);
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
    generation = useRef(0);
  useEffect(() => {
    if (!connected || !authorized) generation.current++;
  }, [connected, authorized]);
  const creationKey = useRef(Crypto.randomUUID()),
    planCreationKey = useRef(Crypto.randomUUID());
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);
  const supported = snapshot.capabilities?.includes("task_center");
  const teamsEnabled =
    snapshot.capabilities?.includes(memberTeamTasksCapability) &&
    snapshot.teamCollaborationEnabled === true;
  useEffect(() => {
    if (teamsEnabled && authorized) return;
    setSection((current) => (current === "teams" ? "inbox" : current));
    setPersonalAssignment(undefined);
  }, [teamsEnabled, authorized]);
  const request = <T,>(method: string, args: Record<string, unknown> = {}) =>
    connection.request<T>(method, args);
  const refreshSchedule = async (entry: RemoteSchedule) => {
    const next = await readSchedule(deviceId, entry.id);
    if (mounted.current)
      setSchedule((current) =>
        current?.id === entry.id && current.revision === entry.revision ? next : current,
      );
  };
  const load = async (append = false) => {
    if (!connected || !authorized || !supported || section === "teams") return;
    const token = ++generation.current;
    setLoading(true);
    try {
      if (section === "inbox") {
        // Fetch every page before classifying: a stage can span legacy states
        // and a first page alone cannot provide trustworthy filters or counts.
        const items = new Map<string, TaskInboxItem>();
        let offset = 0;
        let next: TaskInboxPage;
        do {
          next = await request<TaskInboxPage>("task_inbox_list", { offset });
          if (!mounted.current || generation.current !== token) return;
          for (const entry of next.items) items.set(entry.id, entry);
          offset += next.items.length;
        } while (next.items.length && offset < next.total);
        setPage({ ...next, items: [...items.values()], total: items.size });
      } else {
        const next = await request<{ items: RemoteSchedule[]; total: number }>("schedule_list", {
          offset: append ? schedules.length : 0,
        });
        if (mounted.current && generation.current === token) {
          setSchedules((p) => (append ? [...p, ...next.items] : next.items));
          setScheduleTotal(next.total);
        }
      }
    } catch (e) {
      if (mounted.current && generation.current === token) setError((e as Error).message);
    } finally {
      if (mounted.current && generation.current === token) setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [
    connected,
    authorized,
    section,
    deviceId,
    snapshot.taskInboxCounts?.pending,
    snapshot.taskInboxCounts?.started,
    snapshot.taskInboxCounts?.dismissed,
    snapshot.scheduleCount,
  ]);
  useEffect(() => {
    void load();
    if (schedule && connected) void refreshSchedule(schedule).catch(() => {});
    if (item?.state === "started" && connected)
      void readTask(deviceId, item.id)
        .then((next) => {
          if (mounted.current)
            setItem((current) =>
              current?.id === next.id && current.revision <= next.revision ? next : current,
            );
        })
        .catch(() => {});
  }, [snapshot.taskCenterVersion]);
  const perform = async (fn: () => Promise<void>, refresh = true) => {
    if (lock.current || !connected || !authorized) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
      if (refresh && mounted.current) await load();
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
  const showTarget = (entry: TaskCenterTarget, fromTeam = false) => {
    const task = entry.kind === "task" ? entry.item : undefined;
    if (task) indicators.markViewed(indicators.task(task));
    const plan = entry.kind === "schedule" ? entry.item : undefined;
    setSection(fromTeam ? "teams" : entry.kind === "task" ? "inbox" : "schedules");
    setItem(task);
    setDraft(task ? taskDraft(task) : undefined);
    setSchedule(plan);
    setPlan(plan);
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
    if (!target || !authorized || !supported) return;
    setGuide(false);
    setResult(undefined);
    setError("");
    showTarget(target);
    onTargetOpened?.();
  }, [target, authorized, supported]);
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
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <SelectTrigger
        label={
          options.find((o) => o.value === value)?.label || localize("请选择", "Choose an option")
        }
        accessibilityLabel={label}
        disabled={busy || !connected}
        onPress={() => choose(label, value, options, select)}
      />
    </View>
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
  const disabled = busy || !connected || !authorized;
  const planChanged = !!(
    schedule &&
    plan &&
    scheduleSettingsKeys.some((key) => JSON.stringify(plan[key]) !== JSON.stringify(schedule[key]))
  );
  const planConflict = !!(schedule && plan && plan.revision !== schedule.revision);
  const detail = guide || !!draft || !!plan || !!result;
  const counts = taskFilterCounts(page.items);
  const filtered = page.items.filter((entry) => taskMatches(entry, state, query));
  useEffect(() => {
    setVisibleCount(30);
  }, [state, query]);
  return (
    <View style={s.root}>
      {!supported ? (
        <View style={s.empty}>
          <Ionicons name="desktop-outline" size={28} color={colors.muted} />
          <Text style={s.emptyTitle}>
            {connected
              ? localize("请更新电脑端 Lumo", "Update Lumo on your computer")
              : localize("连接电脑，查看任务中心", "Connect a computer to use Task Center")}
          </Text>
          <Text style={s.description}>
            {connected
              ? localize(
                  "当前电脑尚未提供任务收件箱和定时任务管理。",
                  "This computer has yet to expose the Task Inbox and schedule management.",
                )
              : localize(
                  "任务保存在执行电脑上，连接后即可确认、执行和清理。",
                  "Tasks are stored on the computer that runs them. Connect it to review, run, or clean up tasks.",
                )}
          </Text>
        </View>
      ) : (
        <>
          {detail ? (
            <View style={s.detailBar}>
              <Action
                title={localize("返回列表", "Back to list")}
                icon="chevron-back"
                disabled={busy}
                onPress={() => {
                  if (guide) setGuide(false);
                  else if (result) setResult(undefined);
                  else {
                    setDraft(undefined);
                    setItem(undefined);
                    setPlan(undefined);
                    setSchedule(undefined);
                  }
                  setNotice("");
                  setError("");
                }}
              />
              <Text style={s.detailLabel}>
                {guide
                  ? localize("接入说明", "Setup guide")
                  : result
                    ? localize("交付结果", "Deliverables")
                    : draft
                      ? localize("任务详情", "Task details")
                      : localize("定时计划", "Schedule")}
              </Text>
            </View>
          ) : (
            <View style={[s.sectionBar, teamsEnabled && { flexWrap: "wrap" }]}>
              <MobileTabs
                id="task-center-section"
                label={localize("任务中心", "Task Center")}
                variant="segmented"
                trackTestID="task-center-section-track"
                tabs={[
                  { value: "schedules", label: localize("定时任务", "Schedules") },
                  { value: "inbox", label: localize("收件箱", "Inbox") },
                  ...(teamsEnabled
                    ? [{ value: "teams" as const, label: localize("团队任务", "Team tasks") }]
                    : []),
                ]}
                value={section}
                onChange={(next) => {
                  setSection(next);
                  if (next !== "teams") setPersonalAssignment(undefined);
                  setQuery("");
                  setError("");
                }}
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
                    disabled={disabled}
                    onPress={section === "inbox" ? newItem : newSchedule}
                  />
                </View>
              )}
            </View>
          )}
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
          {!!error && (
            <View accessibilityRole="alert" style={s.notice}>
              <Text style={[s.noticeText, { color: colors.danger }]}>
                {connectionMessage(error)}
              </Text>
              <Action
                title={localize("刷新", "Refresh")}
                onPress={() => {
                  setError("");
                  void load();
                }}
                disabled={busy}
              />
            </View>
          )}
          {!!notice && (
            <View accessibilityLiveRegion="polite" style={s.notice}>
              <Text style={s.noticeText}>{notice}</Text>
              {undo && (
                <Action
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
          <ScrollView
            ref={scrollRef}
            style={{ flex: 1 }}
            contentContainerStyle={s.content}
            keyboardShouldPersistTaps="handled"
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
                  primary
                  disabled={!connected}
                  onPress={() => onOpenSession(result.sessionId)}
                />
              </View>
            ) : draft ? (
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
                  <Field
                    label={localize("任务名称", "Task name")}
                    value={draft.title}
                    onChange={(v) => updateDraft("title", v)}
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
                    <Field
                      label={localize("任务说明", "Instructions")}
                      value={draft.instruction}
                      onChange={(v) => updateDraft("instruction", v)}
                      multiline
                      disabled={disabled}
                    />
                    <View style={s.columns}>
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
                    </View>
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
                    <Field
                      label={localize("补充说明", "Additional instructions")}
                      value={draft.note}
                      onChange={(v) => updateDraft("note", v)}
                      multiline
                      optional
                      disabled={disabled}
                      placeholder={localize(
                        "补充范围、验收要求或注意事项…",
                        "Add scope, acceptance criteria, or notes…",
                      )}
                    />
                    {[
                      ...new Set([
                        ...(item?.requiredParameters || []),
                        ...Object.keys(draft.parameters),
                      ]),
                    ].map((key) => (
                      <Field
                        key={key}
                        label={key}
                        value={draft.parameters[key] || ""}
                        onChange={(v) =>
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
                        title={localize("恢复任务", "Restore task")}
                        icon="refresh-outline"
                        disabled={disabled}
                        onPress={() => void perform(() => manageTask(item, "unarchive"))}
                      />
                    ) : (
                      <View style={s.rowActions}>
                        {item?.sessionId && (
                          <Action
                            title={localize("查看执行会话", "View execution conversation")}
                            icon="open-outline"
                            primary
                            disabled={disabled}
                            onPress={() => onOpenSession(item!.sessionId!)}
                          />
                        )}
                        <Action
                          title={localize("管理任务", "Manage task")}
                          disabled={disabled}
                          onPress={() => setManagedTask(item)}
                        />
                      </View>
                    )}
                  </>
                )}
              </View>
            ) : plan ? (
              <View style={s.form}>
                <View style={s.taskHeading}>
                  <Text style={s.eyebrow}>{localize("定时计划", "Schedule")}</Text>
                  {schedule && (
                    <Text style={s.status}>
                      {schedule.enabled
                        ? localize("已启用", "Enabled")
                        : localize("已暂停", "Paused")}
                    </Text>
                  )}
                </View>
                {planConflict ? (
                  <View style={{ gap: 4 }}>
                    <Text style={s.description}>
                      {localize(
                        "电脑上的计划已更新，当前草稿已保留。重新载入将使用电脑上的最新计划。",
                        "The schedule on the computer changed. Your draft is still here. Reload to use the latest version from the computer.",
                      )}
                    </Text>
                    <Action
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
                <Field
                  label={localize("计划名称", "Schedule name")}
                  value={plan.name}
                  onChange={(v) => updatePlan("name", v)}
                  disabled={disabled}
                />
                <Field
                  label={localize("任务指令", "Task instructions")}
                  value={plan.prompt}
                  onChange={(v) => updatePlan("prompt", v)}
                  multiline
                  disabled={disabled}
                />
                <View style={s.columns}>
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
                </View>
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
                <View style={plan.frequency === "once" ? s.oneTimeFields : s.columns}>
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
                    <Field
                      label={localize("间隔分钟", "Interval in minutes")}
                      value={String(plan.intervalMinutes)}
                      onChange={(v) => updatePlan("intervalMinutes", Number(v))}
                      numeric
                      disabled={disabled}
                    />
                  ) : (
                    <Field
                      label={
                        plan.frequency === "once"
                          ? localize("日期与时间", "Date and time")
                          : localize("执行时间", "Run time")
                      }
                      value={plan.time}
                      onChange={(v) => updatePlan("time", v)}
                      disabled={disabled}
                      placeholder={plan.frequency === "once" ? "2026-12-14 09:00" : "09:00"}
                    />
                  )}
                </View>
                {plan.frequency === "weekly" && (
                  <View style={s.field}>
                    <Text style={s.label}>{localize("执行日期", "Days to run")}</Text>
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
                        <Pressable
                          key={day}
                          accessibilityRole="checkbox"
                          accessibilityLabel={localize("星期{1}", "{1}", day)}
                          accessibilityState={{ checked: plan.weekdays?.includes(index) }}
                          aria-checked={!!plan.weekdays?.includes(index)}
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
                        >
                          <View
                            style={[s.dayFace, plan.weekdays?.includes(index) && s.selectedDay]}
                          >
                            <Text style={s.dayLabel}>{day}</Text>
                          </View>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                )}
                {plan.frequency === "monthly" && (
                  <Field
                    label={localize("每月几日", "Day of the month")}
                    value={String(plan.monthDay || 1)}
                    onChange={(v) => updatePlan("monthDay", Number(v))}
                    numeric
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
                  <View style={s.field}>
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
                    <View style={s.sectionHeading}>
                      <Text style={s.label}>{localize("执行记录", "Execution history")}</Text>
                      <Action
                        title={localize("刷新", "Refresh")}
                        icon="refresh-outline"
                        disabled={disabled}
                        onPress={() => void perform(() => refreshSchedule(schedule))}
                      />
                    </View>
                    {!schedule.runs.length && (
                      <Text style={s.description}>
                        {localize("尚未运行，下一次：", "No previous runs. Next:")}
                        {date(schedule.nextRun)}
                      </Text>
                    )}
                    {schedule.runs.map((run) => (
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
                          title={localize("查看交付", "View deliverables")}
                          icon="document-text-outline"
                          disabled={disabled}
                          onPress={() => void showResult(run)}
                        />
                      </View>
                    ))}
                    <View style={s.deleteArea}>
                      <Action
                        title={
                          deleteConfirm
                            ? localize("确认删除计划", "Confirm schedule deletion")
                            : localize("删除计划", "Delete schedule")
                        }
                        danger
                        disabled={disabled || schedule.busy || planConflict}
                        onPress={() =>
                          deleteConfirm ? void planAction("delete") : setDeleteConfirm(true)
                        }
                      />
                      {deleteConfirm && (
                        <Action
                          title={localize("取消", "Cancel")}
                          onPress={() => setDeleteConfirm(false)}
                        />
                      )}
                    </View>
                  </>
                )}
              </View>
            ) : section === "teams" ? (
              teamsEnabled &&
              authorized && (
                <MemberTeamTasks
                  deviceId={deviceId}
                  connected={connected}
                  deliveryAvailable={
                    snapshot.capabilities?.includes(memberTeamDeliveryCapability) === true
                  }
                  version={snapshot.teamCollaborationVersion}
                  personalTask={personalAssignment}
                  clearPersonalTask={() => setPersonalAssignment(undefined)}
                  scrollToTop={() => scrollRef.current?.scrollTo({ y: 0, animated: false })}
                  openExecution={async (id) => {
                    const next = await readTask(deviceId, id);
                    if (mounted.current) showTarget({ kind: "task", item: next }, true);
                  }}
                />
              )
            ) : section === "inbox" ? (
              <>
                <ScrollView
                  horizontal
                  accessibilityRole="tablist"
                  accessibilityLabel={localize("任务状态", "Task status")}
                  showsHorizontalScrollIndicator={false}
                  style={s.stateTabs}
                  contentContainerStyle={s.stateTabsContent}
                >
                  {taskFilters.map(({ id: v, label }) => (
                    <Pressable
                      key={v}
                      accessibilityRole="tab"
                      accessibilityLabel={`${label} ${counts[v]}`}
                      accessibilityState={{ selected: state === v }}
                      aria-selected={state === v}
                      onPress={() => {
                        setState(v);
                      }}
                      style={[s.stateTab, state === v && s.stateActive]}
                    >
                      <View style={s.stateFace}>
                        <Text style={[s.stateLabel, state === v && { color: colors.text }]}>
                          {label} <Text style={s.count}>{counts[v]}</Text>
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                </ScrollView>
                <View style={s.search}>
                  <Ionicons name="search-outline" size={14} color={colors.muted} />
                  <ThemedTextInput
                    value={query}
                    onChangeText={setQuery}
                    accessibilityLabel={localize("搜索任务", "Search tasks")}
                    placeholder={localize("搜索任务", "Search tasks")}
                    placeholderTextColor={colors.muted}
                    variant="inline"
                    style={s.searchInput}
                  />
                  <Action
                    title={localize("刷新", "Refresh")}
                    disabled={disabled}
                    onPress={() => {
                      setError("");
                      void load();
                    }}
                  />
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
                                    : entry.state === "started"
                                      ? localize("继续执行", "Resume execution")
                                      : localize("执行", "Run")
                              }
                              icon={
                                missing || modelError || taskInboxStage(entry) === "clarify"
                                  ? "create-outline"
                                  : "play-outline"
                              }
                              primary={!missing && !modelError}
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
                              title={localize("更多", "More")}
                              icon="ellipsis-horizontal"
                              iconOnly
                              disabled={disabled}
                              onPress={() => setManagedTask(entry)}
                            />
                            {entry.sessionId && (
                              <Action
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
                                primary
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
                  <View style={s.empty}>
                    <Ionicons name="file-tray-outline" size={27} color={colors.muted} />
                    <Text style={s.emptyTitle}>
                      {query.trim()
                        ? localize("没有匹配的任务", "No matching tasks")
                        : state === "all"
                          ? localize("暂无任务", "No tasks yet")
                          : localize(
                              "暂无{1}任务",
                              "No tasks in “{1}”",
                              taskFilters.find((filter) => filter.id === state)?.label,
                            )}
                    </Text>
                    {query.trim() ? (
                      <Action
                        title={localize("清除搜索", "Clear search")}
                        onPress={() => setQuery("")}
                      />
                    ) : state === "all" ? (
                      <Action
                        title={localize("新建任务", "New task")}
                        disabled={disabled}
                        onPress={newItem}
                      />
                    ) : (
                      <Action
                        title={localize("查看全部任务", "View all tasks")}
                        onPress={() => setState("all")}
                      />
                    )}
                  </View>
                )}
                {filtered.length > visibleCount && (
                  <Action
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
                          !entry.enabled && { backgroundColor: colors.canvas, color: colors.muted },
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
                  <View style={s.empty}>
                    <Ionicons name="time-outline" size={27} color={colors.muted} />
                    <Text style={s.emptyTitle}>
                      {localize("安排下一件事", "Schedule your next task")}
                    </Text>
                    <Text style={s.description}>
                      {localize(
                        "新建计划，让电脑按时处理重复的工作。",
                        "Create a schedule so the computer can handle recurring work.",
                      )}
                    </Text>
                  </View>
                )}
                {schedules.length < scheduleTotal && (
                  <Action
                    title={localize("加载更多计划", "Load more schedules")}
                    disabled={disabled}
                    onPress={() => void load(true)}
                  />
                )}
              </>
            )}
            {loading && <ActivityIndicator color={colors.muted} style={{ padding: 16 }} />}
          </ScrollView>
          {draft && editable && (
            <View style={s.footer}>
              <Text style={s.footerHint}>
                {missing ||
                  localize(
                    "确认后在电脑新建会话执行",
                    "Confirm to run in a new conversation on the computer",
                  )}
              </Text>
              <View style={s.footerActions}>
                {item && (
                  <Action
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
                <Action
                  title={localize("保存", "Save")}
                  disabled={disabled || !draft.title.trim()}
                  onPress={saveTask}
                />
                <View style={{ flex: 1 }} />
                <Action
                  title={busy ? localize("正在处理…", "Working…") : localize("开始执行", "Start")}
                  icon="play-outline"
                  primary
                  disabled={disabled || !!missing}
                  onPress={() =>
                    item
                      ? void start(item, draft)
                      : void perform(async () => {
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
                        })
                  }
                />
              </View>
            </View>
          )}
          {plan && !result && (
            <View style={s.footer}>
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
                <Action
                  title={
                    busy ? localize("正在处理…", "Working…") : localize("保存计划", "Save schedule")
                  }
                  primary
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
            </View>
          )}
        </>
      )}
      {managedTask && (
        <NavigationModal
          visible
          transparent
          animationType="none"
          onRequestClose={() => !busy && setManagedTask(undefined)}
        >
          <View style={s.overlay}>
            <Pressable
              style={StyleSheet.absoluteFill}
              accessibilityRole="button"
              accessibilityLabel={localize("关闭任务操作", "Close task actions")}
              disabled={busy}
              onPress={() => setManagedTask(undefined)}
            />
            <View accessibilityViewIsModal style={s.sheet}>
              <Text style={s.sheetTitle}>{managedTask?.title}</Text>
              {!!error && (
                <Text accessibilityRole="alert" style={[s.body, { color: colors.danger }]}>
                  {connectionMessage(error)}
                </Text>
              )}
              {managedTask && (
                <>
                  {managedTask.sessionId && (
                    <Action
                      title={localize("查看执行会话", "View execution conversation")}
                      disabled={disabled}
                      onPress={() => {
                        setManagedTask(undefined);
                        onOpenSession(managedTask.sessionId!);
                      }}
                    />
                  )}
                  {taskInboxStage(managedTask) === "review" && (
                    <Action
                      title={localize("验收完成", "Accept delivery")}
                      icon="checkmark-outline"
                      primary
                      disabled={disabled}
                      onPress={() => void perform(() => manageTask(managedTask, "accept"))}
                    />
                  )}
                  {taskInboxStage(managedTask) === "review" &&
                    managedTask.executionLinked !== false &&
                    managedTask.sessionId &&
                    managedTask.runId &&
                    !managedTask.recordedStage && (
                      <Action
                        title={localize("提出修改", "Request changes")}
                        icon="create-outline"
                        disabled={disabled}
                        onPress={() => {
                          setReviewTask(managedTask);
                          setReviewNote("");
                          setManagedTask(undefined);
                        }}
                      />
                    )}
                  {managedTask.recordedStage === "running" && (
                    <Action
                      title={localize("提交审核", "Submit for review")}
                      icon="checkmark-outline"
                      primary
                      disabled={disabled}
                      onPress={() => {
                        setReviewTask(managedTask);
                        setReviewNote("");
                        setManagedTask(undefined);
                      }}
                    />
                  )}
                  {taskInboxStage(managedTask) === "running" && !managedTask.recordedStage ? (
                    <Action
                      title={localize("停止执行", "Stop execution")}
                      icon="stop-outline"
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
                    <Action
                      title={localize("归档任务", "Archive task")}
                      icon="archive-outline"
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
                </>
              )}
              <Action
                title={localize("取消", "Cancel")}
                disabled={busy}
                onPress={() => setManagedTask(undefined)}
              />
            </View>
          </View>
        </NavigationModal>
      )}
      {confirmation && (
        <NavigationModal
          visible
          transparent
          animationType="none"
          onRequestClose={() => !busy && setConfirmation(undefined)}
        >
          <View style={s.overlay}>
            <View accessibilityViewIsModal style={s.sheet}>
              <Text style={s.sheetTitle}>{confirmation?.title}</Text>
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
                  danger={confirmation?.action === "stop"}
                  disabled={disabled}
                  onPress={() =>
                    confirmation &&
                    void perform(() => manageTask(confirmation.item, confirmation.action))
                  }
                />
              </View>
            </View>
          </View>
        </NavigationModal>
      )}
      {reviewTask && (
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
            <View accessibilityViewIsModal style={s.sheet}>
              <Text style={s.sheetTitle}>
                {submittingRecordedReview
                  ? localize("提交审核", "Submit for review")
                  : localize("提出修改", "Request changes")}
              </Text>
              <Text style={s.body}>{reviewTask?.title}</Text>
              <Field
                label={
                  submittingRecordedReview
                    ? localize("交付依据", "Delivery evidence")
                    : localize("修改要求", "Requested changes")
                }
                value={reviewNote}
                onChange={setReviewNote}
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
                  primary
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
            </View>
          </KeyboardAvoidingView>
        </NavigationModal>
      )}
      <NavigationModal
        visible={!!choice}
        transparent
        animationType="none"
        onRequestClose={() => setChoice(undefined)}
      >
        <View style={s.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel={localize("取消选择", "Cancel selection")}
            onPress={() => setChoice(undefined)}
          />
          <View accessibilityViewIsModal style={s.sheet}>
            <Text style={s.sheetTitle}>{choice?.title}</Text>
            <ScrollView>
              {choice?.options.map((option) => (
                <Pressable
                  key={option.value}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: choice.value === option.value }}
                  onPress={() => {
                    choice.select(option.value);
                    setChoice(undefined);
                  }}
                  style={s.option}
                >
                  <Text style={s.body}>{option.label}</Text>
                  {choice.value === option.value && (
                    <Ionicons name="checkmark" size={17} color={colors.text} />
                  )}
                </Pressable>
              ))}
            </ScrollView>
            <Action title={localize("取消", "Cancel")} onPress={() => setChoice(undefined)} />
          </View>
        </View>
      </NavigationModal>
    </View>
  );
}

const useStyles = createThemedStyles(({ colors, nav }) => ({
  root: { flex: 1, minHeight: 0, backgroundColor: colors.surface },
  content: { paddingBottom: 20, paddingHorizontal: 16 },
  sectionBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 8,
    paddingHorizontal: 16,
    gap: 10,
  },
  stateTabs: {
    flexGrow: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  stateTabsContent: { flexDirection: "row", gap: 20 },
  stateTab: {
    minHeight: compactControl.targetSize,
    justifyContent: "center",
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  stateFace: { ...compactControl.face, paddingHorizontal: 0 },
  stateLabel: { ...compactControl.label, color: colors.secondary },
  stateActive: { borderBottomColor: colors.text },
  count: { fontSize: 11, color: colors.muted },
  search: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  searchInput: { flex: 1, minWidth: 0 },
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
  detailBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    marginBottom: 16,
    paddingHorizontal: 12,
  },
  detailLabel: { fontSize: 12, color: colors.muted },
  form: { gap: 18, paddingBottom: 14 },
  taskHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  eyebrow: { fontSize: 11, color: colors.muted },
  title: { fontSize: 18, fontWeight: "600", color: colors.text, lineHeight: 27 },
  field: { width: "100%", flexShrink: 1, gap: 7, minWidth: 0 },
  label: { fontSize: 12, fontWeight: "500", color: colors.text },
  muted: { fontSize: 11, color: colors.muted, fontWeight: "400" },
  textarea: { maxHeight: 260 },
  columns: { flexDirection: "row", gap: 12 },
  oneTimeFields: { gap: 8 },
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
    minHeight: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 10,
    paddingHorizontal: 16,
    paddingBottom: 3,
    gap: 3,
    backgroundColor: colors.surface,
  },
  footerHint: { fontSize: 11, color: colors.muted, lineHeight: 18 },
  footerActions: { flexDirection: "row", gap: 5, alignItems: "center" },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    backgroundColor: colors.canvas,
    paddingHorizontal: 10,
    borderRadius: 7,
    marginBottom: 10,
    marginHorizontal: 16,
  },
  noticeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 19,
    color: colors.secondary,
    paddingVertical: 10,
  },
  empty: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 48,
    paddingHorizontal: 22,
    gap: 12,
  },
  emptyTitle: { fontSize: 16, color: colors.text, fontWeight: "500" },
  listHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  planActions: { flexDirection: "row", gap: 12 },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 12,
  },
  runRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  resultText: { fontSize: 13, lineHeight: 23, color: colors.text },
  deleteArea: { flexDirection: "row", gap: 10, marginTop: 6 },
  days: { flexDirection: "row", gap: 4 },
  day: { minHeight: compactControl.targetSize, flex: 1, justifyContent: "center" },
  dayFace: {
    ...compactControl.face,
    paddingHorizontal: 0,
    alignItems: "center",
    backgroundColor: colors.canvas,
  },
  selectedDay: { backgroundColor: nav.selected },
  dayLabel: { ...compactControl.label, color: colors.text },
  overlay: { flex: 1, justifyContent: "flex-end", backgroundColor: colors.softScrim },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 17,
    borderTopRightRadius: 17,
    padding: 20,
    paddingBottom: 28,
    maxHeight: "75%",
    gap: 12,
  },
  sheetTitle: { fontSize: 16, fontWeight: "600", color: colors.text },
  option: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
}));
