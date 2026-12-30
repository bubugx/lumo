import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Linking, Platform, StyleSheet, Text, View } from "react-native";
import * as Crypto from "expo-crypto";
import {
  memberTeamTaskPageSize,
  readTeamDeliveryFile,
  teamDeliveryFileName,
  type CollaborationCommandInput,
  type CollaborationDeliveryDraft,
  type CollaborationDeliveryFilePage,
  type CollaborationStage,
  type CollaborationTaskFilter,
  type RemoteCollaborationPage,
  type RemoteCollaborationReceipt,
  type RemoteCollaborationTask,
} from "@lumo/protocol/team-collaboration";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { connection } from "./connection";
import { Action, Pressable } from "./MobileControls";
import { FieldInput } from "./MobileFormControls";
import Ionicons from "./MobileIcon";
import { connectionMessage, localize } from "./mobile-copy";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";
import { PreferenceSelect } from "./PreferenceSelect";
import { MobileTabs } from "./MobileTabs";
import { FileTypeIcon } from "./FileTypeIcon";

type DetailTab = "progress" | "delivery" | "discussion";
type IconName = React.ComponentProps<typeof Ionicons>["name"];

type Form = {
  heading: string;
  destructive?: boolean;
  fields?: { key: string; label: string; limit: number; multiline?: boolean; optional?: boolean }[];
  member?: boolean;
  group?: boolean;
  submit: string;
  command: (
    values: Record<string, string>,
    selectedArtifacts: string[],
  ) => CollaborationCommandInput;
  artifacts?: CollaborationDeliveryDraft["artifacts"];
  omittedArtifacts?: number;
  initial?: Record<string, string>;
  localId?: string;
  openedRevision?: number;
};

function stageName(stage: CollaborationStage) {
  return {
    offered: localize("待接收", "Awaiting acceptance"),
    clarify: localize("待澄清", "Clarifying"),
    ready: localize("待执行", "Ready"),
    running: localize("执行中", "In progress"),
    review: localize("待验收", "In review"),
    done: localize("已完成", "Done"),
  }[stage];
}

function taskFilters(): { value: CollaborationTaskFilter; label: string }[] {
  return [
    { value: "all", label: localize("全部", "All") },
    { value: "action", label: localize("待我处理", "Needs action") },
    { value: "assigned", label: localize("分派给我", "To me") },
    { value: "sent", label: localize("我分派的", "By me") },
  ];
}

function DeliveryArtifact({
  name,
  link,
  selection,
  pending,
  openDisabled,
  onOpen,
}: {
  name: string;
  link: boolean;
  selection?: { checked: boolean; disabled: boolean; toggle: () => void };
  pending: boolean;
  openDisabled: boolean;
  onOpen: () => void;
}) {
  const s = useStyles();
  const { colors } = useMobileTheme();
  const details = (
    <>
      <View style={s.artifactIcon}>
        {link ? (
          <Ionicons name="link-outline" size={18} color={colors.secondary} />
        ) : (
          <FileTypeIcon path={name} size={20} />
        )}
      </View>
      <Text numberOfLines={1} ellipsizeMode="middle" style={s.artifactName}>
        {name}
      </Text>
    </>
  );
  return (
    <View style={s.artifactCard}>
      {selection && (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={name}
          accessibilityState={{ checked: selection.checked }}
          aria-checked={selection.checked}
          disabled={selection.disabled}
          style={[s.artifactControl, s.grow]}
          onPress={selection.toggle}
        >
          <Ionicons
            name={selection.checked ? "checkbox-outline" : "square-outline"}
            size={19}
            color={colors.accent}
          />
          {details}
        </Pressable>
      )}
      <Pressable
        accessibilityRole={link ? "link" : "button"}
        accessibilityLabel={localize("打开 {1}", "Open {1}", name)}
        accessibilityState={{ busy: pending }}
        aria-busy={pending}
        disabled={openDisabled}
        style={[s.artifactControl, selection ? s.artifactAction : s.grow]}
        onPress={onOpen}
      >
        {!selection && details}
        {pending ? (
          <ActivityIndicator size={16} color={colors.accent} />
        ) : (
          <Ionicons name="open-outline" size={16} color={colors.secondary} />
        )}
      </Pressable>
    </View>
  );
}

export function MemberTeamTasks({
  deviceId,
  connected,
  visible,
  deliveryAvailable,
  version,
  personalTask,
  clearPersonalTask,
  scrollToTop,
  openExecution,
}: {
  deviceId: string;
  connected: boolean;
  visible: boolean;
  deliveryAvailable: boolean;
  version?: number;
  personalTask?: TaskInboxItem;
  clearPersonalTask: () => void;
  scrollToTop: () => void;
  openExecution: (id: string) => Promise<void>;
}) {
  const s = useStyles();
  const { colors } = useMobileTheme();
  const [page, setPage] = useState<RemoteCollaborationPage>();
  const [teamId, setTeamId] = useState("");
  const [taskId, setTaskId] = useState("");
  const [detail, setDetail] = useState<RemoteCollaborationTask>();
  const [filter, setFilter] = useState<CollaborationTaskFilter>("all");
  const [offset, setOffset] = useState(0);
  const [loadedScope, setLoadedScope] = useState("");
  const scope = `${filter}:${offset}`;
  const [form, setForm] = useState<Form>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [selectedArtifacts, setSelectedArtifacts] = useState<string[]>([]);
  const [downloading, setDownloading] = useState("");
  const [change, setChange] = useState(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const [taskLoading, setTaskLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selectedTab, setSelectedTab] = useState<DetailTab>();
  const [syncing, setSyncing] = useState(false);
  const syncPending = useRef(false);
  const active = useRef(true);
  const locked = useRef(false);
  const readSequence = useRef(0);
  const lastCommand = useRef<{ key: string; id: string } | undefined>(undefined);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      readSequence.current++;
    };
  }, []);

  async function load(refresh = false) {
    if (!connected) return;
    const sequence = ++readSequence.current;
    try {
      const next = await connection.requestToDevice<RemoteCollaborationPage>(
        deviceId,
        "member_teams_list",
        {
          teamId,
          offset,
          filter,
          refresh,
        },
      );
      if (!active.current || readSequence.current !== sequence) return;
      if (offset && offset >= next.total) {
        setOffset(
          Math.max(0, Math.floor((next.total - 1) / memberTeamTaskPageSize)) *
            memberTeamTaskPageSize,
        );
        return;
      }
      setPage(next);
      setLoadedScope(scope);
      if (teamId && teamId !== next.team?.id) setTeamId(next.team?.id || "");
      if (refresh && taskId) setChange((value) => value + 1);
    } catch (error) {
      if (
        active.current &&
        sequence === readSequence.current &&
        (refresh || !page || switchingTeam || loadedScope !== scope)
      )
        setError(connectionMessage((error as Error).message));
    } finally {
      if (active.current && sequence === readSequence.current) setInitialLoading(false);
    }
  }
  useEffect(() => {
    if (!visible) return;
    void load();
    return () => {
      readSequence.current++;
    };
  }, [visible, connected, deviceId, teamId, offset, filter, version, change]);
  useEffect(() => {
    if (!visible || !taskId || !connected) return;
    let current = true;
    void connection
      .requestToDevice<RemoteCollaborationTask>(deviceId, "member_team_task_get", { id: taskId })
      .then((next) => {
        if (current)
          setDetail((previous) =>
            previous?.task.id === next.task.id && previous.task.revision > next.task.revision
              ? previous
              : next,
          );
      })
      .catch((error: Error) => {
        if (!current) return;
        if (detail?.task.id !== taskId) setError(connectionMessage(error.message));
      })
      .finally(() => {
        if (current) setTaskLoading(false);
      });
    return () => {
      current = false;
    };
  }, [visible, connected, deviceId, taskId, version, change]);

  useEffect(() => {
    if (Platform.OS === "web" && form) {
      document.getElementById("member-team-form-heading")?.focus({ preventScroll: true });
    }
  }, [form]);

  const switchingTeam = !!teamId && teamId !== page?.team?.id;
  const team = switchingTeam ? undefined : page?.team;
  const memberId = page?.memberId;
  const memberName = (id: string) => team?.members.find((item) => item.id === id)?.name || id;
  const eligible = team?.members.filter((member) => !member.accessDisabled) ?? [];
  const commandDisabled = !connected || busy;
  const task = detail?.task.id === taskId ? detail.task : undefined;
  const delivery = task?.deliveries.at(-1);
  const detailTab = selectedTab ?? (delivery && task?.stage === "review" ? "delivery" : "progress");
  const taskRevision = task && { taskId: task.id, revision: task.revision };
  function openTask(id: string) {
    setTaskId(id);
    setDetail(undefined);
    setTaskLoading(true);
    setError("");
    setSelectedTab(undefined);
    scrollToTop();
  }
  function selectTeam(id: string) {
    setTeamId(id);
    setOffset(0);
    setTaskId("");
    setError("");
    scrollToTop();
  }
  function showForm(next: Form) {
    setValues(next.initial ?? {});
    scrollToTop();
    setSelectedArtifacts(next.artifacts?.map(({ id }) => id) ?? []);
    setForm({ ...next, openedRevision: task?.revision });
    setError("");
  }
  async function openDelivery() {
    if (!task || !taskRevision || commandDisabled || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      const draft = deliveryAvailable
        ? await connection.requestToDevice<CollaborationDeliveryDraft>(
            deviceId,
            "member_team_delivery_draft",
            { taskId: task.id },
          )
        : { summary: task.progress || "", artifacts: [], omitted: 0 };
      if (!active.current) return;
      showForm({
        heading: localize("提交交付", "Submit delivery"),
        submit: localize("确认交付", "Confirm delivery"),
        fields: [
          {
            key: "summary",
            label: localize("交付说明", "Delivery summary"),
            limit: 16000,
            multiline: true,
          },
        ],
        initial: { summary: draft.summary },
        artifacts: draft.artifacts,
        omittedArtifacts: draft.omitted,
        command: ({ summary }, artifactIds) => ({
          action: "deliver",
          summary,
          ...taskRevision,
          ...(deliveryAvailable ? { artifactIds } : { artifacts: [] }),
        }),
      });
    } catch (reason) {
      if (active.current) setError(connectionMessage((reason as Error).message));
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }
  async function openOutput(artifact: string, preview = false) {
    if (downloading || !task) return;
    setError("");
    setDownloading(artifact);
    try {
      if (/^https?:\/\//i.test(artifact)) {
        await Linking.openURL(artifact);
        return;
      }
      const { name, chunks } = await readTeamDeliveryFile((offset) =>
        connection.requestToDevice<CollaborationDeliveryFilePage>(
          deviceId,
          "member_team_delivery_file",
          {
            taskId: task.id,
            artifact,
            offset,
            preview,
          },
        ),
      );
      if (!active.current) return;
      if (Platform.OS === "web") {
        const url = URL.createObjectURL(new Blob(chunks));
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        return;
      }
      const { Directory, File, Paths } = await import("expo-file-system");
      const Sharing = await import("expo-sharing");
      if (!(await Sharing.isAvailableAsync())) {
        throw Error(localize("当前设备不支持打开文件", "This device cannot open the file"));
      }
      const directory = new Directory(Paths.cache, Crypto.randomUUID());
      directory.create();
      const file = new File(directory, name.replace(/[/\\]/g, "_"));
      file.create();
      const handle = file.open();
      try {
        for (const chunk of chunks) handle.writeBytes(new Uint8Array(chunk));
      } finally {
        handle.close();
      }
      await Sharing.shareAsync(file.uri);
    } catch (reason) {
      if (active.current) setError(connectionMessage((reason as Error).message));
    } finally {
      if (active.current) setDownloading("");
    }
  }
  function cancelForm() {
    setForm(undefined);
    clearPersonalTask();
    setError("");
    scrollToTop();
  }
  async function sync() {
    if (!connected || syncPending.current) return;
    syncPending.current = true;
    setSyncing(true);
    setError("");
    try {
      await load(true);
    } finally {
      syncPending.current = false;
      if (active.current) setSyncing(false);
    }
  }
  async function runCommand(command: CollaborationCommandInput, localId?: string) {
    if (commandDisabled || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    const key = JSON.stringify([command, localId]);
    const commandId =
      lastCommand.current?.key === key ? lastCommand.current.id : Crypto.randomUUID();
    lastCommand.current = { key, id: commandId };
    try {
      const receipt = await connection.requestToDevice<RemoteCollaborationReceipt>(
        deviceId,
        "member_teams_command",
        { request: { ...command, commandId }, localId },
      );
      if (!active.current) return;
      lastCommand.current = undefined;
      if (command.action === "deliver") setSelectedTab("delivery");
      if (form) scrollToTop();
      setForm(undefined);
      clearPersonalTask();
      if (command.action === "create-team" || command.action === "join") selectTeam(receipt.teamId);
      if (command.action === "leave-team") selectTeam("");
      if (command.action === "create-task" && receipt.taskId) openTask(receipt.taskId);
      if (receipt.detail) {
        setDetail(receipt.detail);
        setTaskLoading(false);
      }
    } catch (error) {
      if (active.current) setError(connectionMessage((error as Error).message));
    } finally {
      locked.current = false;
      if (active.current) {
        setBusy(false);
        setChange((value) => value + 1);
      }
    }
  }

  function createTask(parentId?: string) {
    if (!team) return;
    showForm({
      heading: parentId
        ? localize("分派子任务", "Assign subtask")
        : personalTask
          ? localize("分派已有任务", "Assign existing task")
          : localize("分派团队任务", "Assign team task"),
      fields: [
        { key: "title", label: localize("任务名称", "Task name"), limit: 160 },
        {
          key: "instruction",
          label: localize("任务要求", "Task instructions"),
          limit: 16000,
          multiline: true,
        },
      ],
      member: true,
      group: true,
      submit: localize("分派任务", "Assign task"),
      localId: personalTask?.id,
      initial: personalTask && { title: personalTask.title, instruction: personalTask.instruction },
      command: ({ title, instruction, assignee, group }) => ({
        action: "create-task",
        teamId: team.id,
        parentId,
        title,
        instruction,
        assignee,
        group: group || "",
      }),
    });
  }
  function membership(action: "join" | "create-team") {
    const join = action === "join";
    const heading = join ? localize("加入团队", "Join team") : localize("创建团队", "Create team");
    const name = page?.profileName;
    showForm({
      heading,
      submit: heading,
      fields: [
        join
          ? {
              key: "code",
              label: localize("团队邀请码", "Team invitation code"),
              limit: 4096,
            }
          : { key: "name", label: localize("团队名称", "Team name"), limit: 80 },
        ...(!name
          ? [{ key: "memberName", label: localize("成员名称", "Member name"), limit: 80 }]
          : []),
      ],
      initial: name ? { memberName: name } : undefined,
      command: ({ code, name, memberName }) =>
        join ? { action: "join", code, memberName } : { action: "create-team", name, memberName },
    });
  }
  function textForm(
    heading: string,
    label: string,
    limit: number,
    command: (text: string) => CollaborationCommandInput,
    initial?: string,
    optional = false,
  ) {
    showForm({
      heading,
      fields: [{ key: "text", label, limit, multiline: true, optional }],
      submit: heading,
      initial: initial ? { text: initial } : undefined,
      command: ({ text }) => command(text || ""),
    });
  }
  const button = (
    label: string,
    onPress: () => void,
    primary = false,
    disabled = false,
    icon?: IconName,
    options?: {
      quiet?: boolean;
      pending?: boolean;
      destructive?: boolean;
      iconOnly?: boolean;
      accessibilityLabel?: string;
    },
  ) => (
    <Action
      title={label}
      accessibilityLabel={options?.accessibilityLabel}
      disabled={disabled || busy}
      pending={options?.pending}
      onPress={onPress}
      icon={icon}
      iconOnly={options?.iconOnly}
      destructive={options?.destructive}
      variant={primary && !options?.destructive ? "primary" : options?.quiet ? "quiet" : "default"}
      style={s.button}
    />
  );
  const heading = (label: string) => (
    <Text accessibilityRole="header" style={s.heading}>
      {label}
    </Text>
  );
  const status = (stage: CollaborationStage) => (
    <Text style={[s.status, stage === "done" && s.completedStatus]}>{stageName(stage)}</Text>
  );
  const syncButton = button(
    localize("同步", "Sync"),
    () => void sync(),
    false,
    !connected || syncing,
    "sync-outline",
    { iconOnly: true, quiet: true, pending: syncing },
  );
  const loadingIndicator = (label: string) => (
    <ActivityIndicator
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      color={colors.accent}
      style={s.loading}
    />
  );
  const feedback = (
    <>
      {!!error && (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      )}
      {connected && !!page?.error && <Text style={s.muted}>{connectionMessage(page.error)}</Text>}
    </>
  );
  const taskChanged = form?.openedRevision !== undefined && form.openedRevision !== task?.revision;
  const validForm =
    !!form &&
    !taskChanged &&
    (!page?.accessDisabled || !form.member) &&
    (!form.member || eligible.some(({ id }) => id === values.assignee)) &&
    (form.fields ?? []).every(({ key, optional }) => optional || values[key]?.trim());
  const roster = eligible.map(({ id, name }) => ({ value: id, label: name }));
  let content: ReactNode;
  if (form) {
    content = (
      <>
        <Text
          nativeID="member-team-form-heading"
          accessibilityRole="header"
          {...(Platform.OS === "web" && { tabIndex: -1 as const })}
          style={[s.heading, s.formHeading]}
        >
          {form.heading}
        </Text>
        {form.fields?.map((field) => (
          <View key={field.key} style={s.field}>
            <Text style={s.label}>
              {field.label}
              {field.optional && <Text style={s.muted}>{localize("（可选）", " (optional)")}</Text>}
            </Text>
            <FieldInput
              accessibilityLabel={field.label}
              placeholder={
                field.key === "code" ? localize("粘贴邀请码", "Paste invitation code") : undefined
              }
              value={values[field.key] ?? ""}
              editable={!commandDisabled}
              maxLength={field.limit}
              multiline={field.multiline}
              autoCapitalize={field.key === "code" ? "none" : "sentences"}
              autoCorrect={field.key !== "code"}
              onChangeText={(value) => setValues((current) => ({ ...current, [field.key]: value }))}
            />
          </View>
        ))}
        {form.member && (
          <View style={s.formChoices}>
            <View style={[s.field, s.choiceField]}>
              <Text style={s.label}>{localize("执行人", "Assignee")}</Text>
              <PreferenceSelect
                compact
                disabled={commandDisabled}
                id="member-team-assignee"
                icon="person-outline"
                label={localize("执行人", "Assignee")}
                preference={values.assignee || ""}
                options={[{ value: "", label: localize("选择成员", "Choose a member") }, ...roster]}
                onChange={(assignee) => setValues((current) => ({ ...current, assignee }))}
              />
            </View>
            {form.group && !!team?.groups.length && (
              <View style={[s.field, s.choiceField]}>
                <Text style={s.label}>{localize("分组", "Group")}</Text>
                <PreferenceSelect
                  compact
                  disabled={commandDisabled}
                  id="member-team-group"
                  icon="folder-outline"
                  label={localize("分组", "Group")}
                  preference={values.group || ""}
                  options={[
                    { value: "", label: localize("未分组", "No group") },
                    ...team.groups.map((group) => ({ value: group, label: group })),
                  ]}
                  onChange={(group) => setValues((current) => ({ ...current, group }))}
                />
              </View>
            )}
          </View>
        )}
        {form.artifacts && (
          <View style={s.field}>
            <Text style={s.label}>{localize("成果（可选）", "Deliverables (optional)")}</Text>
            {form.artifacts.length ? (
              form.artifacts.map((artifact) => {
                const checked = selectedArtifacts.includes(artifact.id);
                const output = artifact.url || artifact.id;
                return (
                  <DeliveryArtifact
                    key={artifact.id}
                    name={artifact.name}
                    link={!!artifact.url}
                    selection={{
                      checked,
                      disabled: commandDisabled,
                      toggle: () =>
                        setSelectedArtifacts((current) =>
                          checked
                            ? current.filter((id) => id !== artifact.id)
                            : [...current, artifact.id],
                        ),
                    }}
                    onOpen={() => void openOutput(output, true)}
                    openDisabled={busy || !!downloading}
                    pending={downloading === output}
                  />
                );
              })
            ) : (
              <Text style={s.muted}>
                {localize("本次执行没有可附带的产物。", "There are no outputs to attach.")}
              </Text>
            )}
          </View>
        )}
        {!!form.omittedArtifacts && (
          <Text style={s.muted}>
            {localize(
              "有 {1} 个文件超过交付的大小或数量上限。",
              "{1} files exceeded the delivery size or count limit.",
              form.omittedArtifacts,
            )}
          </Text>
        )}
        {feedback}
        {taskChanged && (
          <Text accessibilityRole="alert" style={s.error}>
            {localize(
              "任务已更新，请返回详情核对后重新打开操作。",
              "This task changed. Review its details before reopening this action.",
            )}
          </Text>
        )}
        <View style={[s.actions, s.formActions]}>
          {button(localize("取消", "Cancel"), cancelForm, false, false, undefined, { quiet: true })}
          {!!error &&
            !!taskId &&
            button(localize("刷新任务", "Refresh task"), () => void load(true), false, !connected)}
          {button(
            form.submit,
            () =>
              void runCommand(
                form.command(
                  Object.fromEntries(
                    Object.entries(values).map(([key, value]) => [key, value.trim()]),
                  ),
                  selectedArtifacts,
                ),
                form.localId,
              ),
            !form.destructive,
            commandDisabled || !validForm,
            undefined,
            { pending: busy, destructive: form.destructive },
          )}
        </View>
      </>
    );
  } else if (taskId && !personalTask) {
    const offered = task?.stage === "offered";
    const assigned = task?.assignee === memberId;
    const working =
      task?.stage === "ready" || task?.stage === "running" || task?.stage === "clarify";
    const writable = !!task && !task.summaryOnly && task.stage !== "done";
    content = (
      <>
        <View style={s.toolbar}>
          {button(
            localize("返回列表", "Back to list"),
            () => {
              setTaskId("");
              setError("");
              scrollToTop();
            },
            false,
            busy,
            "chevron-back",
            { quiet: true, accessibilityLabel: localize("返回团队任务", "Back to team tasks") },
          )}
          <View style={s.actions}>
            {writable &&
              assigned &&
              detail?.localId &&
              button(
                localize("执行任务", "Execution"),
                () => {
                  void openExecution(detail.localId!).catch((error: Error) =>
                    setError(connectionMessage(error.message)),
                  );
                },
                false,
                commandDisabled,
                "arrow-forward-outline",
                {
                  quiet: true,
                  accessibilityLabel: localize("查看执行任务", "Open execution task"),
                },
              )}
            {syncButton}
          </View>
        </View>
        {feedback}
        {taskLoading && loadingIndicator(localize("正在读取任务详情", "Reading task details"))}
        {task && taskRevision && (
          <>
            <View style={s.overview}>
              <View style={s.titleRow}>
                <View style={s.grow}>{heading(task.title)}</View>
                {status(task.stage)}
              </View>
              <View style={s.metadata}>
                <Text style={s.muted}>
                  {localize("执行人 {1}", "Assignee: {1}", memberName(task.assignee))}
                </Text>
                <Text style={s.muted}>
                  {localize("分派人 {1}", "Assigned by {1}", memberName(task.assigner))}
                </Text>
                {!!(task.group || task.type) && (
                  <Text style={s.muted}>{task.group || task.type}</Text>
                )}
              </View>
              {!!task.instruction && (
                <Text selectable style={s.body}>
                  {task.instruction}
                </Text>
              )}
              {task.summaryOnly && (
                <Text style={s.muted}>
                  {localize(
                    "任务参与人可以查看进展、交付和讨论。",
                    "Task participants can view progress, deliveries and discussions.",
                  )}
                </Text>
              )}
              {detail?.parent &&
                button(
                  detail.parent.title,
                  () => openTask(detail.parent!.id),
                  false,
                  busy,
                  "return-up-back-outline",
                  { quiet: true },
                )}
              {writable && offered && (assigned || task.assigner === memberId) && (
                <View style={s.actions}>
                  {assigned &&
                    button(
                      localize("接收任务", "Accept task"),
                      () => void runCommand({ action: "accept", ...taskRevision }),
                      true,
                      commandDisabled,
                      "checkmark",
                      { pending: busy },
                    )}
                  {assigned &&
                    task.assigner !== memberId &&
                    button(
                      localize("退回任务", "Return task"),
                      () =>
                        textForm(
                          localize("退回任务", "Return task"),
                          localize("退回原因", "Reason for returning"),
                          2000,
                          (note) => ({ action: "decline", note, ...taskRevision }),
                        ),
                      false,
                      commandDisabled,
                    )}
                  {task.assigner === memberId &&
                    button(
                      localize("调整分派", "Reassign"),
                      () =>
                        showForm({
                          heading: localize("调整分派", "Reassign"),
                          member: true,
                          initial: { assignee: task.assignee },
                          submit: localize("保存分派", "Save assignment"),
                          command: ({ assignee }) => ({
                            action: "assign",
                            assignee,
                            ...taskRevision,
                          }),
                        }),
                      false,
                      commandDisabled,
                    )}
                </View>
              )}
            </View>
            {!task.summaryOnly && (
              <>
                <MobileTabs<DetailTab>
                  id="member-team-detail"
                  label={localize("任务详情", "Task details")}
                  panelId="member-team-detail-panel"
                  tabs={[
                    { value: "progress", label: localize("进展", "Progress") },
                    { value: "delivery", label: localize("交付", "Delivery") },
                    { value: "discussion", label: localize("讨论", "Discussion") },
                  ]}
                  value={detailTab}
                  onChange={setSelectedTab}
                />
                <View
                  nativeID="member-team-detail-panel"
                  role="tabpanel"
                  aria-labelledby={`member-team-detail-${detailTab}`}
                  style={s.panel}
                >
                  {detailTab === "progress" && (
                    <>
                      <View style={s.panelBar}>
                        <Text selectable style={[task.progress ? s.body : s.muted, s.grow]}>
                          {task.progress || localize("暂无进展说明", "No progress note yet")}
                        </Text>
                        {writable &&
                          assigned &&
                          working &&
                          button(
                            localize("更新进展", "Update progress"),
                            () =>
                              textForm(
                                localize("更新进展", "Update progress"),
                                localize("进展说明", "Progress note"),
                                4000,
                                (summary) => ({
                                  action: "progress",
                                  stage: task.stage as "ready" | "running" | "clarify",
                                  summary,
                                  ...taskRevision,
                                }),
                                task.progress,
                              ),
                            false,
                            commandDisabled,
                            "create-outline",
                          )}
                      </View>
                      {!!task.events.length && (
                        <View style={s.stack}>
                          <Text style={s.label}>{localize("任务动态", "Activity")}</Text>
                          {task.events
                            .slice(-12)
                            .reverse()
                            .map((event, index, events) => (
                              <View key={event.id} style={s.eventRow}>
                                <View style={s.eventTrack} aria-hidden>
                                  {index < events.length - 1 && <View style={s.eventLine} />}
                                  <View style={s.eventDot} />
                                </View>
                                <Text style={[s.muted, s.grow, s.eventText]}>
                                  {memberName(event.author)} · {event.text}
                                </Text>
                              </View>
                            ))}
                        </View>
                      )}
                      {writable &&
                        working &&
                        (assigned || task.assigner === memberId) &&
                        button(
                          localize("分派子任务", "Assign subtask"),
                          () => createTask(task.id),
                          false,
                          commandDisabled,
                          "add",
                        )}
                    </>
                  )}
                  {detailTab === "delivery" && (
                    <>
                      {(!delivery || (writable && assigned && working)) && (
                        <View style={s.panelBar}>
                          {!delivery && (
                            <Text style={[s.muted, s.grow]}>
                              {localize("暂无交付", "No deliveries yet")}
                            </Text>
                          )}
                          {writable &&
                            assigned &&
                            working &&
                            button(
                              localize("提交交付", "Submit delivery"),
                              () => void openDelivery(),
                              true,
                              commandDisabled,
                              "arrow-up-outline",
                              { pending: busy },
                            )}
                        </View>
                      )}
                      {[...task.deliveries].reverse().map((item) => (
                        <View key={item.version} style={s.delivery}>
                          <View style={s.titleRow}>
                            <Text selectable style={[s.body, s.grow]}>
                              {item.summary}
                            </Text>
                            <Text style={s.version}>v{item.version}</Text>
                          </View>
                          {item.artifacts.map((value, index) => {
                            const name = teamDeliveryFileName(value);
                            const link = /^https?:\/\//i.test(value);
                            return name || link ? (
                              <DeliveryArtifact
                                key={index}
                                name={name || value}
                                link={link}
                                openDisabled={!!downloading}
                                pending={downloading === value}
                                onOpen={() => void openOutput(value)}
                              />
                            ) : (
                              <Text key={index} selectable style={s.body}>
                                {value}
                              </Text>
                            );
                          })}
                          {!!item.feedback && (
                            <Text selectable style={s.muted}>
                              {localize("验收意见", "Review notes")} · {item.feedback}
                            </Text>
                          )}
                        </View>
                      ))}
                      {delivery && task.stage === "review" && task.reviewer === memberId && (
                        <View style={s.actions}>
                          {button(
                            localize("请调整", "Request changes"),
                            () =>
                              textForm(
                                localize("请调整", "Request changes"),
                                localize("验收意见", "Review notes"),
                                4000,
                                (feedback) => ({
                                  action: "review",
                                  verdict: "rework",
                                  version: delivery.version,
                                  feedback,
                                  ...taskRevision,
                                }),
                              ),
                            false,
                            commandDisabled,
                          )}
                          {button(
                            localize("通过验收", "Accept delivery"),
                            () =>
                              textForm(
                                localize("通过验收", "Accept delivery"),
                                localize("验收意见", "Review notes"),
                                4000,
                                (feedback) => ({
                                  action: "review",
                                  verdict: "accept",
                                  version: delivery.version,
                                  feedback,
                                  ...taskRevision,
                                }),
                                undefined,
                                true,
                              ),
                            true,
                            commandDisabled,
                            "checkmark",
                          )}
                        </View>
                      )}
                    </>
                  )}
                  {detailTab === "discussion" && (
                    <>
                      {(!task.threads.length || writable) && (
                        <View style={s.panelBar}>
                          {!task.threads.length && (
                            <Text style={[s.muted, s.grow]}>
                              {localize("暂无讨论", "No discussion yet")}
                            </Text>
                          )}
                          {writable &&
                            button(
                              localize("发起讨论", "Start discussion"),
                              () =>
                                textForm(
                                  localize("发起讨论", "Start discussion"),
                                  localize("讨论内容", "Discussion"),
                                  8000,
                                  (text) => ({
                                    action: "discuss",
                                    title: Array.from(text).slice(0, 80).join(""),
                                    text,
                                    anchor: "task",
                                    blocking: false,
                                    ...taskRevision,
                                  }),
                                ),
                              false,
                              commandDisabled,
                              "chatbubble-outline",
                            )}
                        </View>
                      )}
                      {task.threads.map((thread) => (
                        <View key={thread.id} style={s.thread}>
                          {!thread.messages[0]?.text.startsWith(thread.title) && (
                            <Text style={s.label}>{thread.title}</Text>
                          )}
                          {thread.messages.map((message) => (
                            <View key={message.id} style={s.message}>
                              <Text style={s.label}>{memberName(message.author)}</Text>
                              <Text selectable style={s.body}>
                                {message.text}
                              </Text>
                            </View>
                          ))}
                          {!!thread.conclusion && (
                            <Text selectable style={s.muted}>
                              {thread.conclusion}
                            </Text>
                          )}
                          {writable &&
                            !thread.resolved &&
                            button(
                              localize("回复", "Reply"),
                              () =>
                                textForm(
                                  localize("回复讨论", "Reply to discussion"),
                                  localize("回复", "Reply"),
                                  8000,
                                  (text) => ({
                                    action: "reply",
                                    threadId: thread.id,
                                    text,
                                    ...taskRevision,
                                  }),
                                ),
                              false,
                              commandDisabled,
                              "return-up-back-outline",
                              { quiet: true },
                            )}
                        </View>
                      ))}
                    </>
                  )}
                </View>
              </>
            )}
            {!!detail?.children.length && (
              <View style={s.stack}>
                <Text style={s.label}>{localize("子任务", "Subtasks")}</Text>
                {detail.children.map((child) => (
                  <Pressable
                    key={child.id}
                    accessibilityRole="button"
                    style={s.taskRow}
                    onPress={() => openTask(child.id)}
                  >
                    <Text style={[s.rowTitle, s.grow]}>{child.title}</Text>
                    {status(child.stage)}
                    <Ionicons name="chevron-forward" size={16} color={colors.secondary} />
                  </Pressable>
                ))}
              </View>
            )}
          </>
        )}
      </>
    );
  } else {
    const teamPicker = !!page?.teams.length && (
      <View style={s.grow}>
        <PreferenceSelect
          compact
          id="member-team-picker"
          icon="people-outline"
          label={localize("团队", "Team")}
          preference={teamId || team?.id || ""}
          options={page.teams.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={selectTeam}
        />
      </View>
    );
    content = (
      <>
        {initialLoading &&
          connected &&
          !page &&
          loadingIndicator(localize("正在读取团队任务", "Reading team tasks"))}
        {feedback}
        {!!page?.teams.length && (
          <View style={s.toolbar}>
            {teamPicker}
            {!personalTask && (
              <>
                {button(
                  localize("分派任务", "Assign task"),
                  () => createTask(),
                  true,
                  commandDisabled || !team || !!page.accessDisabled,
                )}
                {syncButton}
              </>
            )}
          </View>
        )}
        {switchingTeam ? (
          loadingIndicator(localize("正在读取团队任务", "Reading team tasks"))
        ) : page?.accessDisabled ? (
          <Text style={s.muted}>
            {localize("该团队的访问权限已停用。", "Access to this team has been suspended.")}
          </Text>
        ) : personalTask ? (
          <>
            {heading(localize("分派已有任务", "Assign existing task"))}
            <Text style={s.body}>{personalTask.title}</Text>
            {!team && (
              <Text style={s.muted}>
                {localize("先加入或创建团队。", "Join or create a team first.")}
              </Text>
            )}
            <View style={s.actions}>
              {button(localize("取消", "Cancel"), clearPersonalTask)}
              {button(
                localize("继续分派", "Continue assignment"),
                () => createTask(),
                true,
                commandDisabled || !team,
              )}
            </View>
          </>
        ) : team && page ? (
          <>
            <MobileTabs
              id="member-team-filter"
              label={localize("任务范围", "Task filter")}
              panelId="member-team-list"
              tabs={taskFilters()}
              value={filter}
              onChange={(value) => {
                if (!connected || value === filter) return;
                setError("");
                setFilter(value);
                setOffset(0);
              }}
            />
            <View
              nativeID="member-team-list"
              role="tabpanel"
              aria-labelledby={`member-team-filter-${filter}`}
            >
              {scope !== loadedScope &&
                connected &&
                !error &&
                loadingIndicator(localize("正在读取团队任务", "Reading team tasks"))}
              {scope === loadedScope && !page.tasks.length && (
                <Text style={s.empty}>{localize("这里还没有任务", "No tasks here yet")}</Text>
              )}
              {scope === loadedScope &&
                page.tasks.map((entry, index) => (
                  <Pressable
                    key={entry.id}
                    accessibilityRole="button"
                    style={[s.taskRow, index === page.tasks.length - 1 && s.lastTaskRow]}
                    onPress={() => openTask(entry.id)}
                  >
                    <View style={s.rowCopy}>
                      <Text style={s.rowTitle}>{entry.title}</Text>
                      <Text style={s.muted}>
                        {memberName(entry.assignee)}
                        {!!(entry.group || entry.type) && ` · ${entry.group || entry.type}`}
                      </Text>
                    </View>
                    {status(entry.stage)}
                    <Ionicons name="chevron-forward" size={16} color={colors.secondary} />
                  </Pressable>
                ))}
            </View>
            {scope === loadedScope && page.total > memberTeamTaskPageSize && (
              <View style={s.actions}>
                {button(
                  localize("上一页", "Previous"),
                  () => setOffset(offset - memberTeamTaskPageSize),
                  false,
                  offset === 0,
                )}
                <Text style={s.muted}>
                  {offset + 1}–{Math.min(offset + memberTeamTaskPageSize, page.total)} /{" "}
                  {page.total}
                </Text>
                {button(
                  localize("下一页", "Next"),
                  () => setOffset(offset + memberTeamTaskPageSize),
                  false,
                  offset + memberTeamTaskPageSize >= page.total,
                )}
              </View>
            )}
          </>
        ) : (
          page && (
            <View style={s.overview}>
              {heading(localize("加入一个团队", "Join a team"))}
              <Text style={s.muted}>
                {localize(
                  "用成员发给你的邀请码加入。",
                  "Use an invitation code from a team member.",
                )}
              </Text>
            </View>
          )
        )}
        {page?.enabled && (
          <View style={[s.actions, !!team && s.membershipActions]}>
            {button(
              localize("加入团队", "Join team"),
              () => membership("join"),
              false,
              commandDisabled,
            )}
            {button(
              localize("创建团队", "Create team"),
              () => membership("create-team"),
              false,
              commandDisabled,
            )}
            {team &&
              team.members.find(({ id }) => id === memberId)?.role !== "owner" &&
              button(
                localize("退出团队", "Leave team"),
                () =>
                  showForm({
                    heading: localize("退出「{1}」", "Leave {1}", team.name),
                    submit: localize("确认退出", "Confirm leave"),
                    destructive: true,
                    command: () => ({ action: "leave-team", teamId: team.id }),
                  }),
                false,
                commandDisabled,
              )}
          </View>
        )}
        {!!error &&
          !page &&
          button(localize("重试", "Retry"), () => void load(), false, !connected)}
      </>
    );
  }
  return <View style={s.root}>{content}</View>;
}

const useStyles = createThemedStyles(({ colors }) => ({
  root: { gap: 12, width: "100%", maxWidth: 640, alignSelf: "center" },
  heading: { fontSize: 19, fontWeight: "700", lineHeight: 26, color: colors.text },
  formHeading: { ...(Platform.OS === "web" && { outlineWidth: 0 }) },
  label: { fontSize: 13, fontWeight: "600", color: colors.text },
  body: { fontSize: 15, lineHeight: 23, color: colors.text },
  muted: { fontSize: 13, lineHeight: 19, color: colors.secondary },
  empty: { fontSize: 13, lineHeight: 19, color: colors.secondary, paddingVertical: 8 },
  error: { fontSize: 14, lineHeight: 20, color: colors.danger },
  artifactCard: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 9,
    backgroundColor: colors.surface,
  },
  artifactControl: {
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
    minHeight: 44,
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    ...(Platform.OS === "web" && { outlineColor: colors.accent, outlineOffset: -2 }),
  },
  artifactIcon: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
    backgroundColor: colors.canvas,
  },
  artifactName: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: "600", color: colors.text },
  artifactAction: { width: 44, paddingHorizontal: 0, justifyContent: "center" },
  loading: { paddingVertical: 16 },
  grow: { flex: 1, minWidth: 0 },
  stack: { gap: 4 },
  toolbar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  button: { alignSelf: "flex-start" },
  overview: { gap: 8 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  metadata: { flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 2 },
  panel: { gap: 12 },
  panelBar: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 },
  thread: {
    gap: 8,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  message: { gap: 2, paddingVertical: 4 },
  delivery: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
    borderRadius: 10,
    backgroundColor: colors.canvas,
  },
  version: {
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 16,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    color: colors.secondary,
    backgroundColor: colors.surface,
  },
  eventRow: { flexDirection: "row", gap: 8 },
  eventTrack: { width: 12, alignItems: "center" },
  eventLine: {
    position: "absolute",
    top: 9,
    bottom: -13,
    width: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
  },
  eventDot: {
    height: 6,
    width: 6,
    borderRadius: 3,
    marginTop: 6,
    backgroundColor: colors.secondary,
  },
  eventText: { paddingBottom: 4 },
  formChoices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choiceField: { flexGrow: 1, flexBasis: 128, minWidth: 0 },
  formActions: { justifyContent: "flex-end", paddingTop: 4 },
  membershipActions: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  field: { gap: 4 },
  taskRow: {
    minHeight: 52,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  lastTaskRow: { borderBottomWidth: 0 },
  rowCopy: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 15, lineHeight: 21, color: colors.text, fontWeight: "600" },
  status: {
    maxWidth: "42%",
    flexShrink: 0,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    fontSize: 12,
    lineHeight: 16,
    color: colors.text,
    backgroundColor: colors.brandSoft,
    fontWeight: "600",
  },
  completedStatus: { backgroundColor: colors.mintSoft },
}));
