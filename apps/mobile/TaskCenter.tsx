import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  ScrollView,
  StyleSheet,
  Modal,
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
import { Pressable } from "./MobileControls";
import { colors, navigationColors as nav } from "./mobile-theme";
import Ionicons from "./MobileIcon";
import { TaskInboxGuide } from "./TaskInboxGuide";
import { TaskIndicator, type TaskIndicators } from "./TaskIndicator";
import { TaskModelSettings } from "./TaskModelSettings";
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
    ? new Date(value).toLocaleString("zh-CN", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
const frequencies: { value: ScheduleSettings["frequency"]; label: string }[] = [
  { value: "daily", label: "每天" },
  { value: "weekdays", label: "工作日" },
  { value: "weekly", label: "每周" },
  { value: "monthly", label: "每月" },
  { value: "interval", label: "固定间隔" },
  { value: "once", label: "仅一次" },
];
const scheduleText = (task: RemoteSchedule) =>
  `${frequencies.find((f) => f.value === task.frequency)?.label || ""}${task.frequency === "interval" ? ` · ${task.intervalMinutes} 分钟` : ` · ${task.time}`}`;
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
  icon?: string;
  iconOnly?: boolean;
  primary?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      disabled={disabled}
      onPress={onPress}
      style={s.actionTarget}
    >
      <View style={[s.actionFace, primary && s.actionPrimary]}>
        {icon && (
          <Ionicons
            name={icon as never}
            size={14}
            color={primary ? colors.surface : danger ? colors.danger : colors.secondary}
          />
        )}
        {!iconOnly && (
          <Text
            style={[
              s.actionText,
              primary && { color: colors.surface },
              danger && { color: colors.danger },
            ]}
          >
            {title}
          </Text>
        )}
      </View>
    </Pressable>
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
  return (
    <View style={s.field}>
      <Text style={s.label}>
        {label}
        {optional && <Text style={s.muted}> · 可选</Text>}
      </Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        editable={!disabled}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        keyboardType={numeric ? "number-pad" : "default"}
        style={[s.input, multiline && s.textarea]}
      />
    </View>
  );
}
export type TaskCenterTarget =
  { kind: "task"; item?: TaskInboxItem } | { kind: "schedule"; item?: RemoteSchedule };

async function readTask(deviceId: string, id: string) {
  const item = await connection.requestToDevice<TaskInboxItem>(deviceId, "task_inbox_get", { id });
  if (item?.id !== id || typeof item.title !== "string" || !item.title.trim() || !item.source)
    throw Error("电脑未返回这项任务的详情。");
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
    throw Error("电脑未返回这项定时任务的详情。");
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
  const [section, setSection] = useState<"inbox" | "schedules">("inbox"),
    [state, setState] = useState<TaskFilter>("all");
  const [visibleCount, setVisibleCount] = useState(30);
  const [managedTask, setManagedTask] = useState<TaskInboxItem>();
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
    if (!connected || !authorized || !supported) return;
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
  const perform = async (fn: () => Promise<void>) => {
    if (lock.current || !connected || !authorized) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
      if (mounted.current) await load();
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
  const showTarget = (entry: TaskCenterTarget) => {
    const task = entry.kind === "task" ? entry.item : undefined;
    if (task) indicators.markViewed(indicators.task(task));
    const plan = entry.kind === "schedule" ? entry.item : undefined;
    setSection(entry.kind === "task" ? "inbox" : "schedules");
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
          ? "已请求停止，等待执行电脑确认"
          : action === "archive"
            ? "任务已归档"
            : action === "unarchive"
              ? "任务已恢复"
              : action === "accept"
                ? "已验收完成"
                : "任务已更新",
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
        throw new Error("任务已更新，请核对最新内容后执行。");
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
      setNotice("执行已发起，进入会话可查看进展。");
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
    { value: "", label: "会话目录" },
    ...snapshot.workspaces.map((w) => ({ value: w.id, label: w.name })),
  ];
  const agentOptions = snapshot.agents.map((a) => ({ value: a.id, label: a.name }));
  const permissionOptions = [
    { value: "ask", label: "请求批准" },
    { value: "auto", label: "自动审批" },
    { value: "full", label: "完全访问" },
  ];
  const taskPermissionOptions =
    snapshot.capabilities?.includes("task_default_permission_v1") ||
    draft?.permissionMode === "default"
      ? [{ value: "default", label: "跟随默认权限" }, ...permissionOptions]
      : permissionOptions;
  const configField = (
    label: string,
    value: string,
    options: Choice["options"],
    select: Choice["select"],
  ) => (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={busy || !connected}
        onPress={() => choose(label, value, options, select)}
        style={s.picker}
      >
        <Text numberOfLines={1} style={s.pickerText}>
          {options.find((o) => o.value === value)?.label || "请选择"}
        </Text>
        <Ionicons name="chevron-down" size={13} color={colors.muted} />
      </Pressable>
    </View>
  );
  const newItem = () => {
    creationKey.current = Crypto.randomUUID();
    setItem(undefined);
    setDraft(taskDraft());
    setSettings(false);
    setNotice("");
  };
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
      setNotice("任务已保存。");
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
      setNotice("定时计划已保存。");
    });
  const planAction = (action: string) =>
    perform(async () => {
      if (!schedule) return;
      if (planConflict) throw new Error("计划已更新，请重新载入后操作。");
      if (action !== "delete" && planChanged) throw new Error("请先保存计划中的修改。");
      const next = await request<RemoteSchedule>("schedule_action", {
        id: schedule.id,
        revision: schedule.revision,
        action,
      });
      if (!mounted.current) return;
      if (action === "delete") {
        setSchedule(undefined);
        setPlan(undefined);
        setNotice("定时计划已删除。");
      } else {
        setSchedule(next);
        setPlan(next);
        setNotice(action === "run" ? "已发起新一轮运行，可在执行记录中查看。" : "计划状态已更新。");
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
          title: `${date(entry.started)} · 执行结果`,
          runId: entry.id,
          text: append ? result!.text + next.text : next.text,
        });
    });
  const editable = !item || (taskCanStart(item) && item.state === "pending");
  const missing = draft
    ? taskInboxMissing({
        ...draft,
        projectRequired: item?.projectRequired || false,
        requiredParameters: item?.requiredParameters || [],
      }) || taskModelUnavailable(draft, snapshot.agents)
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
            {connected ? "请更新电脑端 Lumo" : "连接电脑，查看任务中心"}
          </Text>
          <Text style={s.description}>
            {connected
              ? "当前电脑尚未提供任务收件箱和定时任务管理。"
              : "任务保存在执行电脑上，连接后即可确认、执行和清理。"}
          </Text>
        </View>
      ) : (
        <>
          {detail ? (
            <View style={s.detailBar}>
              <Action
                title="返回列表"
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
                {guide ? "接入说明" : result ? "交付结果" : draft ? "任务详情" : "定时计划"}
              </Text>
            </View>
          ) : (
            <View style={s.sectionBar}>
              <View style={s.sectionSwitch}>
                <View
                  pointerEvents="none"
                  testID="task-center-section-track"
                  style={s.sectionTrack}
                />
                {(["schedules", "inbox"] as const).map((v) => (
                  <Pressable
                    key={v}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: section === v }}
                    onPress={() => {
                      setSection(v);
                      setQuery("");
                      setError("");
                    }}
                    style={s.sectionTab}
                  >
                    <View style={[s.sectionFace, section === v && s.sectionActive]}>
                      <Text style={[s.sectionText, section === v && { color: colors.text }]}>
                        {v === "inbox" ? "收件箱" : "定时任务"}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="接入说明"
                  onPress={() => setGuide(true)}
                  style={s.iconTarget}
                >
                  <Ionicons name="help-circle-outline" size={17} color={colors.secondary} />
                </Pressable>
                <Action
                  title="新建"
                  icon="add"
                  disabled={disabled}
                  onPress={section === "inbox" ? newItem : newSchedule}
                />
              </View>
            </View>
          )}
          {!connected && (
            <View style={s.notice}>
              <Ionicons name="cloud-offline-outline" size={14} color={colors.warning} />
              <Text style={s.noticeText}>电脑已离线 · 当前内容为上次读取结果，连接后可操作</Text>
            </View>
          )}
          {!!error && (
            <View accessibilityRole="alert" style={s.notice}>
              <Text style={[s.noticeText, { color: colors.danger }]}>{error}</Text>
              <Action
                title="刷新"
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
                  title="撤销"
                  disabled={disabled}
                  onPress={() =>
                    void perform(async () => {
                      if (undo.state === "dismissed") await taskAction(undo, "restore");
                      else await manageTask(undo, "unarchive");
                      if (mounted.current) {
                        setUndo(undefined);
                        setNotice("任务已恢复。");
                        setState("all");
                      }
                    })
                  }
                />
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭提示"
                onPress={() => setNotice("")}
                style={s.iconTarget}
              >
                <Ionicons name="close" size={15} color={colors.secondary} />
              </Pressable>
            </View>
          )}
          <ScrollView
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
                  {result.text || "本轮暂未产生交付正文。"}
                </Text>
                {result.nextOffset !== null && (
                  <Action
                    title="继续读取"
                    disabled={disabled}
                    onPress={() =>
                      void showResult({ id: result.runId } as RemoteSchedule["runs"][number], true)
                    }
                  />
                )}
                {result.files.length > 0 && (
                  <View style={s.evidence}>
                    <Text style={s.label}>交付文件</Text>
                    {result.files.map((file) => (
                      <Text key={file.path} style={s.body}>
                        {file.name}
                      </Text>
                    ))}
                    <Text style={s.description}>进入执行会话可预览或分享文件。</Text>
                  </View>
                )}
                <Action
                  title="查看执行会话"
                  icon="arrow-up-right"
                  primary
                  disabled={!connected}
                  onPress={() => onOpenSession(result.sessionId)}
                />
              </View>
            ) : draft ? (
              <View style={s.form}>
                <View style={s.taskHeading}>
                  <Text style={s.eyebrow}>
                    {item ? taskSourceLabel(item.source.kind) : "手动添加"}
                  </Text>
                  {item && (
                    <Text style={s.status}>
                      {taskArchived(item) ? "已归档" : taskInboxStatus(item)}
                    </Text>
                  )}
                </View>
                {editable ? (
                  <Field
                    label="任务名称"
                    value={draft.title}
                    onChange={(v) => updateDraft("title", v)}
                    disabled={disabled}
                    placeholder="要做什么？"
                  />
                ) : (
                  <Text style={s.title}>{item!.title}</Text>
                )}
                {item && (
                  <View style={s.evidence}>
                    <Text style={s.label}>
                      {item.recordedStage === "running"
                        ? "进度依据"
                        : item.recordedStage
                          ? "交付依据"
                          : "发现依据"}
                    </Text>
                    <Text style={s.body}>
                      {item.recordedEvidence || item.source.evidence || item.source.name}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="查看来源记录"
                      onPress={() => setEvidence((v) => !v)}
                      style={s.disclosure}
                    >
                      <Text style={s.description}>来源记录</Text>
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
                          {`\n事件：${item.source.eventId}`}
                        </Text>
                        {item.original?.instruction && (
                          <Text selectable style={s.body}>
                            原始任务：{item.original.instruction}
                          </Text>
                        )}
                        {item.source.sessionId && (
                          <Action
                            title="查看来源会话"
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
                      label="任务说明"
                      value={draft.instruction}
                      onChange={(v) => updateDraft("instruction", v)}
                      multiline
                      disabled={disabled}
                    />
                    <View style={s.columns}>
                      {configField(
                        item?.projectRequired ? "执行项目 · 必选" : "执行项目",
                        draft.workspaceId,
                        item?.projectRequired
                          ? [{ value: "", label: "请选择项目" }, ...workspaceOptions.slice(1)]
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
                      {configField("执行器", draft.agentId, agentOptions, (agentId) =>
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
                      label="补充说明"
                      value={draft.note}
                      onChange={(v) => updateDraft("note", v)}
                      multiline
                      optional
                      disabled={disabled}
                      placeholder="补充范围、验收要求或注意事项…"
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
                      accessibilityLabel="执行设置"
                      accessibilityState={{ expanded: settings }}
                      onPress={() => setSettings((v) => !v)}
                      style={s.settings}
                    >
                      <Text style={s.description}>执行设置</Text>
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
                      configField("操作权限", draft.permissionMode, taskPermissionOptions, (v) =>
                        updateDraft("permissionMode", v),
                      )}
                  </>
                ) : (
                  <>
                    <Text selectable style={s.resultText}>
                      {item!.instruction}
                      {item!.note ? `\n\n补充要求：${taskInboxNoteText(item!.note)}` : ""}
                    </Text>
                    {item?.state === "dismissed" ? (
                      <Action
                        title="恢复任务"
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
                        title="恢复任务"
                        icon="refresh-outline"
                        disabled={disabled}
                        onPress={() => void perform(() => manageTask(item, "unarchive"))}
                      />
                    ) : (
                      <View style={s.rowActions}>
                        {item?.sessionId && (
                          <Action
                            title="查看执行会话"
                            icon="arrow-up-right"
                            primary
                            disabled={disabled}
                            onPress={() => onOpenSession(item!.sessionId!)}
                          />
                        )}
                        <Action
                          title="管理任务"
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
                  <Text style={s.eyebrow}>定时计划</Text>
                  {schedule && (
                    <Text style={s.status}>{schedule.enabled ? "已启用" : "已暂停"}</Text>
                  )}
                </View>
                {planConflict ? (
                  <View style={{ gap: 4 }}>
                    <Text style={s.description}>
                      电脑上的计划已更新，当前草稿已保留。重新载入将使用电脑上的最新计划。
                    </Text>
                    <Action
                      title="重新载入计划"
                      icon="refresh-outline"
                      disabled={disabled}
                      onPress={() => void openSchedule(schedule!)}
                    />
                  </View>
                ) : planChanged ? (
                  <Text style={s.description}>有未保存的修改，请先保存再运行或启停计划。</Text>
                ) : null}
                <Field
                  label="计划名称"
                  value={plan.name}
                  onChange={(v) => updatePlan("name", v)}
                  disabled={disabled}
                />
                <Field
                  label="任务指令"
                  value={plan.prompt}
                  onChange={(v) => updatePlan("prompt", v)}
                  multiline
                  disabled={disabled}
                />
                <View style={s.columns}>
                  {configField("执行项目", plan.workspaceId, workspaceOptions, (v) =>
                    updatePlan("workspaceId", v),
                  )}
                  {configField("执行器", plan.agentId, agentOptions, (agentId) =>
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
                <View style={s.columns}>
                  {configField("执行频率", plan.frequency, frequencies, (v) => {
                    updatePlan("frequency", v);
                    updatePlan(
                      "time",
                      v === "once"
                        ? new Date(Date.now() + 3600000).toLocaleString("sv-SE").slice(0, 16)
                        : "09:00",
                    );
                  })}
                  {plan.frequency === "interval" ? (
                    <Field
                      label="间隔分钟"
                      value={String(plan.intervalMinutes)}
                      onChange={(v) => updatePlan("intervalMinutes", Number(v))}
                      numeric
                      disabled={disabled}
                    />
                  ) : (
                    <Field
                      label={plan.frequency === "once" ? "日期与时间" : "执行时间"}
                      value={plan.time}
                      onChange={(v) => updatePlan("time", v)}
                      disabled={disabled}
                      placeholder={plan.frequency === "once" ? "2026-12-14 09:00" : "09:00"}
                    />
                  )}
                </View>
                {plan.frequency === "weekly" && (
                  <View style={s.field}>
                    <Text style={s.label}>执行日期</Text>
                    <View style={s.days}>
                      {["日", "一", "二", "三", "四", "五", "六"].map((day, index) => (
                        <Pressable
                          key={day}
                          accessibilityRole="checkbox"
                          accessibilityLabel={`星期${day}`}
                          accessibilityState={{ checked: plan.weekdays?.includes(index) }}
                          disabled={disabled}
                          onPress={() =>
                            updatePlan(
                              "weekdays",
                              plan.weekdays?.includes(index)
                                ? plan.weekdays.filter((v) => v !== index)
                                : [...(plan.weekdays || []), index],
                            )
                          }
                          style={[
                            s.day,
                            plan.weekdays?.includes(index) && { backgroundColor: nav.selected },
                          ]}
                        >
                          <Text style={s.body}>{day}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                )}
                {plan.frequency === "monthly" && (
                  <Field
                    label="每月几日"
                    value={String(plan.monthDay || 1)}
                    onChange={(v) => updatePlan("monthDay", Number(v))}
                    numeric
                    disabled={disabled}
                  />
                )}
                {configField("操作权限", plan.permissionMode, permissionOptions, (v) =>
                  updatePlan("permissionMode", v),
                )}
                {!!plan.exclusions?.length && (
                  <View style={s.field}>
                    <Text style={s.label}>禁用时间 · {plan.exclusions.length} 条规则</Text>
                    {plan.exclusions.map((rule, index) => (
                      <Text key={index} style={s.description}>
                        {scheduleExclusionText(rule)}
                      </Text>
                    ))}
                    <Text style={s.description}>
                      命中时跳过自动执行，不补跑。规则保留原设置，可在电脑端管理。
                    </Text>
                  </View>
                )}
                {configField(
                  "输出目标",
                  plan.outputTarget || "result",
                  [
                    { value: "result", label: "执行结果" },
                    { value: "task-inbox", label: "任务收件箱" },
                  ],
                  (v) => updatePlan("outputTarget", v),
                )}
                <Text style={s.description}>
                  {plan.outputTarget === "task-inbox"
                    ? "执行器将检查发现的可执行工作逐项提交到收件箱。开启自动调度后，待执行任务会自动启动。原始结果保留在执行记录中。"
                    : "将本轮答复和文件保留在执行记录中。"}
                </Text>
                <Text style={s.description}>
                  时间按执行电脑的时区运行。通知渠道和知识引用保留原设置，可在电脑端管理。
                </Text>
                {schedule && (
                  <>
                    <View style={s.planActions}>
                      <Action
                        title={schedule.enabled ? "暂停计划" : "启用计划"}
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
                        title="立即运行"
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
                      <Text style={s.label}>执行记录</Text>
                      <Action
                        title="刷新"
                        icon="refresh-outline"
                        disabled={disabled}
                        onPress={() => void perform(() => refreshSchedule(schedule))}
                      />
                    </View>
                    {!schedule.runs.length && (
                      <Text style={s.description}>尚未运行，下一次：{date(schedule.nextRun)}</Text>
                    )}
                    {schedule.runs.map((run) => (
                      <View key={run.id} style={s.runRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={s.body}>{date(run.started)}</Text>
                          <Text style={s.description}>
                            {(
                              {
                                thinking: "执行中",
                                completed: "已完成",
                                approval: "等待审批",
                                error: "执行失败",
                                cancelled: "已停止",
                                idle: "待执行",
                              } as Record<string, string>
                            )[run.status] || run.status}
                            {run.dispatchState === "unknown" ? " · 发起结果待核对" : ""}
                          </Text>
                        </View>
                        <Action
                          title="查看交付"
                          icon="document-text-outline"
                          disabled={disabled}
                          onPress={() => void showResult(run)}
                        />
                      </View>
                    ))}
                    <View style={s.deleteArea}>
                      <Action
                        title={deleteConfirm ? "确认删除计划" : "删除计划"}
                        danger
                        disabled={disabled || schedule.busy || planConflict}
                        onPress={() =>
                          deleteConfirm ? void planAction("delete") : setDeleteConfirm(true)
                        }
                      />
                      {deleteConfirm && (
                        <Action title="取消" onPress={() => setDeleteConfirm(false)} />
                      )}
                    </View>
                  </>
                )}
              </View>
            ) : section === "inbox" ? (
              <>
                <ScrollView
                  horizontal
                  accessibilityRole="tablist"
                  accessibilityLabel="任务状态"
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
                      <Text style={[s.description, state === v && { color: colors.text }]}>
                        {label} <Text style={s.count}>{counts[v]}</Text>
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
                <View style={s.search}>
                  <Ionicons name="search-outline" size={14} color={colors.muted} />
                  <TextInput
                    value={query}
                    onChangeText={setQuery}
                    accessibilityLabel="搜索任务"
                    placeholder="搜索任务"
                    placeholderTextColor={colors.muted}
                    style={s.searchInput}
                  />
                  <Action
                    title="刷新"
                    disabled={disabled}
                    onPress={() => {
                      setError("");
                      void load();
                    }}
                  />
                </View>
                {filtered.slice(0, visibleCount).map((entry) => {
                  const missing = taskInboxMissing(entry);
                  const modelError = taskModelUnavailable(entry, snapshot.agents);
                  const indicator = indicators.task(entry);
                  const status = taskArchived(entry) ? "已归档" : taskInboxStatus(entry);
                  return (
                    <View style={s.row} key={entry.id} testID={`task-item-${entry.id}`}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`查看任务：${entry.title}`}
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
                            {taskSourceLabel(entry.source.kind)} ·{" "}
                            {snapshot.workspaces.find((w) => w.id === entry.workspaceId)?.name ||
                              "会话目录"}
                          </Text>
                          <Text style={s.timestamp}>{date(entry.createdAt)}</Text>
                        </View>
                      </Pressable>
                      <View style={s.rowActions}>
                        {taskArchived(entry) ? (
                          <Action
                            title="恢复任务"
                            icon="refresh-outline"
                            disabled={disabled}
                            onPress={() =>
                              void perform(async () => {
                                if (entry.state === "dismissed") await taskAction(entry, "restore");
                                else await manageTask(entry, "unarchive");
                                if (mounted.current) setNotice("任务已恢复");
                              })
                            }
                          />
                        ) : taskCanStart(entry) ? (
                          <>
                            <Action
                              title="更多"
                              icon="ellipsis-horizontal"
                              iconOnly
                              disabled={disabled}
                              onPress={() => setManagedTask(entry)}
                            />
                            <Action
                              title={
                                missing || taskInboxStage(entry) === "clarify"
                                  ? "补充后执行"
                                  : modelError
                                    ? "调整后执行"
                                    : entry.state === "started"
                                      ? "继续执行"
                                      : "执行"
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
                              title="更多"
                              icon="ellipsis-horizontal"
                              iconOnly
                              disabled={disabled}
                              onPress={() => setManagedTask(entry)}
                            />
                            {entry.sessionId && (
                              <Action
                                title={
                                  entry.executionWaiting === "question"
                                    ? "回答问题"
                                    : entry.executionWaiting === "permission"
                                      ? "处理授权"
                                      : "查看会话"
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
                                title="验收完成"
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
                        ? "没有匹配的任务"
                        : state === "all"
                          ? "暂无任务"
                          : `暂无${taskFilters.find((filter) => filter.id === state)?.label}任务`}
                    </Text>
                    {query.trim() ? (
                      <Action title="清除搜索" onPress={() => setQuery("")} />
                    ) : state === "all" ? (
                      <Action title="新建任务" disabled={disabled} onPress={newItem} />
                    ) : (
                      <Action title="查看全部任务" onPress={() => setState("all")} />
                    )}
                  </View>
                )}
                {filtered.length > visibleCount && (
                  <Action
                    title="加载更多任务"
                    disabled={disabled}
                    onPress={() => setVisibleCount((value) => value + 30)}
                  />
                )}
              </>
            ) : (
              <>
                <View style={s.listHeader}>
                  <Text style={s.description}>{scheduleTotal} 个计划 · 由连接的电脑调度</Text>
                  <Action
                    title="刷新"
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
                    accessibilityLabel={`查看定时任务：${entry.name}`}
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
                        {entry.busy ? "运行中" : entry.enabled ? "已启用" : "已暂停"}
                      </Text>
                    </View>
                    <Text style={s.rowDescription}>{scheduleText(entry)}</Text>
                    <View style={s.meta}>
                      <Ionicons name="time-outline" size={12} color={colors.muted} />
                      <Text style={s.description}>
                        {entry.enabled ? `下次 ${date(entry.nextRun)}` : "计划已暂停"}
                      </Text>
                    </View>
                  </Pressable>
                ))}
                {!schedules.length && !loading && (
                  <View style={s.empty}>
                    <Ionicons name="time-outline" size={27} color={colors.muted} />
                    <Text style={s.emptyTitle}>安排下一件事</Text>
                    <Text style={s.description}>新建计划，让电脑按时处理重复的工作。</Text>
                  </View>
                )}
                {schedules.length < scheduleTotal && (
                  <Action
                    title="加载更多计划"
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
              <Text style={s.footerHint}>{missing || "确认后在电脑新建会话执行"}</Text>
              <View style={s.footerActions}>
                {item && (
                  <Action
                    title="归档"
                    icon="archive-outline"
                    disabled={disabled}
                    onPress={() => setConfirmation({ item, action: "archive", title: "归档任务" })}
                  />
                )}
                <Action
                  title="保存"
                  disabled={disabled || !draft.title.trim()}
                  onPress={saveTask}
                />
                <View style={{ flex: 1 }} />
                <Action
                  title={busy ? "正在处理…" : "开始执行"}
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
                            setNotice("执行已发起。");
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
                    ? `下次执行 ${schedule.enabled ? date(schedule.nextRun) : "已暂停"}`
                    : "保存后由电脑按计划执行"}
                </Text>
                <Action
                  title={busy ? "正在处理…" : "保存计划"}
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
        <Modal
          visible
          transparent
          animationType="none"
          onRequestClose={() => !busy && setManagedTask(undefined)}
        >
          <View style={s.overlay}>
            <Pressable
              style={StyleSheet.absoluteFill}
              accessibilityRole="button"
              accessibilityLabel="关闭任务操作"
              disabled={busy}
              onPress={() => setManagedTask(undefined)}
            />
            <View accessibilityViewIsModal style={s.sheet}>
              <Text style={s.sheetTitle}>{managedTask?.title}</Text>
              {!!error && (
                <Text accessibilityRole="alert" style={[s.body, { color: colors.danger }]}>
                  {error}
                </Text>
              )}
              {managedTask && (
                <>
                  {managedTask.sessionId && (
                    <Action
                      title="查看执行会话"
                      disabled={disabled}
                      onPress={() => {
                        setManagedTask(undefined);
                        onOpenSession(managedTask.sessionId!);
                      }}
                    />
                  )}
                  {taskInboxStage(managedTask) === "review" && (
                    <Action
                      title="验收完成"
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
                        title="提出修改"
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
                      title="提交审核"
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
                      title="停止执行"
                      icon="stop-outline"
                      danger
                      disabled={disabled || !!managedTask.controlPending}
                      onPress={() => {
                        setConfirmation({ item: managedTask, action: "stop", title: "停止执行" });
                        setManagedTask(undefined);
                      }}
                    />
                  ) : (
                    <Action
                      title="归档任务"
                      icon="archive-outline"
                      disabled={disabled}
                      onPress={() => {
                        setConfirmation({
                          item: managedTask,
                          action: "archive",
                          title: "归档任务",
                        });
                        setManagedTask(undefined);
                      }}
                    />
                  )}
                </>
              )}
              <Action title="取消" disabled={busy} onPress={() => setManagedTask(undefined)} />
            </View>
          </View>
        </Modal>
      )}
      {confirmation && (
        <Modal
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
                  ? "保留已完成的工作，收到停止回执后可继续执行"
                  : "保留任务和成果，可从归档中恢复"}
              </Text>
              {!!error && (
                <Text accessibilityRole="alert" style={[s.body, { color: colors.danger }]}>
                  {error}
                </Text>
              )}
              <View style={s.footerActions}>
                <Action title="取消" disabled={busy} onPress={() => setConfirmation(undefined)} />
                <Action
                  title={confirmation?.action === "stop" ? "确认停止" : "确认归档"}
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
        </Modal>
      )}
      {reviewTask && (
        <Modal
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
              <Text style={s.sheetTitle}>{submittingRecordedReview ? "提交审核" : "提出修改"}</Text>
              <Text style={s.body}>{reviewTask?.title}</Text>
              <Field
                label={submittingRecordedReview ? "交付依据" : "修改要求"}
                value={reviewNote}
                onChange={setReviewNote}
                multiline
                disabled={disabled}
                placeholder={submittingRecordedReview ? "填写结果说明或依据" : "写明需要调整的内容"}
              />
              {!!error && (
                <Text accessibilityRole="alert" style={[s.body, { color: colors.danger }]}>
                  {error}
                </Text>
              )}
              <View style={s.footerActions}>
                <Action title="取消" disabled={busy} onPress={() => setReviewTask(undefined)} />
                <Action
                  title={submittingRecordedReview ? "提交审核" : "提交并继续执行"}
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
                          submittingRecordedReview ? "已提交审核" : "已提交修改，等待电脑继续执行",
                        );
                      }
                    })
                  }
                />
              </View>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      )}
      <Modal
        visible={!!choice}
        transparent
        animationType="none"
        onRequestClose={() => setChoice(undefined)}
      >
        <View style={s.overlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel="取消选择"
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
            <Action title="取消" onPress={() => setChoice(undefined)} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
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
  sectionSwitch: {
    flexDirection: "row",
    gap: 2,
    paddingHorizontal: 2,
    height: 44,
    alignItems: "center",
  },
  sectionTrack: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 7,
    bottom: 7,
    backgroundColor: colors.canvas,
    borderRadius: 7,
  },
  sectionTab: { minHeight: 44, justifyContent: "center" },
  sectionFace: { height: 26, paddingHorizontal: 10, justifyContent: "center", borderRadius: 5 },
  sectionActive: { backgroundColor: colors.surface },
  sectionText: { fontSize: 12, color: colors.secondary, fontWeight: "500" },
  stateTabs: {
    flexGrow: 0,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  stateTabsContent: { flexDirection: "row", gap: 20 },
  stateTab: {
    minHeight: 44,
    justifyContent: "center",
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  stateActive: { borderBottomColor: colors.text },
  count: { fontSize: 11, color: colors.muted },
  search: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  searchInput: { minHeight: 42, flex: 1, fontSize: 12, color: colors.text },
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
  actionTarget: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    flexShrink: 0,
    alignSelf: "flex-start",
  },
  actionFace: {
    flexDirection: "row",
    gap: 5,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 30,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 6,
  },
  actionPrimary: { backgroundColor: colors.strong },
  actionText: { fontSize: 12, color: colors.secondary, fontWeight: "500" },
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
  input: {
    minHeight: 40,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 13,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  textarea: { minHeight: 96, maxHeight: 260, textAlignVertical: "top", lineHeight: 21 },
  columns: { flexDirection: "row", gap: 12 },
  picker: {
    minHeight: 42,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 7,
    paddingHorizontal: 10,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
  },
  pickerText: { flex: 1, fontSize: 12, color: colors.text },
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
  day: { minHeight: 40, flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 6 },
  overlay: { flex: 1, justifyContent: "flex-end", backgroundColor: "#27272740" },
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
});
