import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Crypto from "expo-crypto";
import {
  collaborationAssignmentActions,
  memberTeamTaskPageSize,
  readTeamDeliveryFile,
  teamDeliveryFileName,
  teamTaskCommentLimit,
  type CollaborationCommandInput,
  type CollaborationDeliveryDraft,
  type CollaborationDeliveryFilePage,
  type CollaborationTask,
  type CollaborationTeam,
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
import { MobilePageHeader } from "./MobilePageHeader";
import { MobileTaskFooter } from "./MobileTaskFooter";
import { TeamMemberAvatar } from "./TeamMemberAvatar";
import { connectionMessage, localize, mobileLanguage } from "./mobile-copy";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";
import { PreferenceSelect } from "./PreferenceSelect";
import { MobileTabs } from "./MobileTabs";
import { FileTypeIcon } from "./FileTypeIcon";
import { useBrowserOverlayBack } from "./navigation";

type DetailTab = "progress" | "delivery" | "comment" | "discussion";
type IconName = React.ComponentProps<typeof Ionicons>["name"];

type Form = {
  heading: string;
  description?: string;
  destructive?: boolean;
  fields?: { key: string; label: string; limit: number; multiline?: boolean; optional?: boolean }[];
  member?: boolean;
  excludeMember?: string;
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

function stageName(stage: CollaborationStage, assignee?: string) {
  return {
    offered:
      assignee === ""
        ? localize("未分派", "Unassigned")
        : localize("待接收", "Awaiting acceptance"),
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
  pageInset = 0,
  teams,
  personalTask,
  clearPersonalTask,
  listHeader,
  notices,
  chatTask,
  openExecution,
}: {
  deviceId: string;
  connected: boolean;
  visible: boolean;
  deliveryAvailable: boolean;
  version?: number;
  pageInset?: number;
  teams?: readonly CollaborationTeam[];
  personalTask?: TaskInboxItem;
  clearPersonalTask?: () => void;
  listHeader?: ReactNode;
  notices?: ReactNode;
  chatTask?: {
    task: CollaborationTask;
    team: CollaborationTeam;
    memberId: string;
    onBack: () => void;
  };
  openExecution?: (id: string) => Promise<void>;
}) {
  const s = useStyles();
  const { colors } = useMobileTheme();
  const [page, setPage] = useState<RemoteCollaborationPage>();
  const [teamId, setTeamId] = useState(chatTask?.team.id ?? "");
  const [taskId, setTaskId] = useState(chatTask?.task.id ?? "");
  const [parentTasks, setParentTasks] = useState<
    { id: string; tab: DetailTab; detail?: RemoteCollaborationTask }[]
  >([]);
  const [detail, setDetail] = useState<RemoteCollaborationTask>();
  const [detailError, setDetailError] = useState("");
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
  const [comment, setComment] = useState("");
  const [syncing, setSyncing] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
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
    const replacingPage = !page || switchingTeam || loadedScope !== scope;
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
      if (!chatTask && replacingPage) setError("");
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
      if (active.current && sequence === readSequence.current && (refresh || replacingPage))
        setError(connectionMessage((error as Error).message));
    } finally {
      if (active.current && sequence === readSequence.current) setInitialLoading(false);
    }
  }
  useEffect(() => {
    if (!visible || chatTask) return;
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
        if (!current) return;
        setDetailError("");
        setDetail((previous) =>
          previous?.task.id === next.task.id && previous.task.revision > next.task.revision
            ? previous
            : next,
        );
      })
      .catch((error: Error) => {
        if (!current) return;
        setDetail(undefined);
        setDetailError(
          connectionMessage(error.message) || localize("无法查看该团队任务", "Task unavailable"),
        );
      })
      .finally(() => {
        if (current) setTaskLoading(false);
      });
    return () => {
      current = false;
    };
  }, [visible, connected, deviceId, taskId, version, change]);

  const switchingTeam = !!teamId && teamId !== page?.team?.id;
  const team = chatTask?.team ?? (switchingTeam ? undefined : page?.team);
  const memberId = chatTask?.memberId ?? page?.memberId;
  const memberProfiles = teams?.find(({ id }) => id === team?.id)?.members;
  const memberIdentity = (id: string, role?: string, compact = false) => {
    const profile = team?.members.find((item) => item.id === id);
    const avatar =
      profile && (profile.avatar ?? memberProfiles?.find((item) => item.id === id)?.avatar);
    const name =
      profile?.name ||
      (id ? localize("团队成员", "Team member") : localize("未分派", "Unassigned"));
    return (
      <View style={s.identity}>
        {!!id && <TeamMemberAvatar name={name} avatar={avatar} size={compact ? 18 : 28} />}
        <View style={s.identityCopy}>
          {role && <Text style={s.identityRole}>{role}</Text>}
          <Text numberOfLines={compact ? 1 : undefined} style={compact ? s.muted : s.label}>
            {name}
          </Text>
        </View>
      </View>
    );
  };
  const eligible = team?.members.filter((member) => !member.accessDisabled) ?? [];
  const commandDisabled = !connected || busy;
  const task =
    detail?.task.id === taskId
      ? detail.task
      : !detailError && chatTask?.task.id === taskId
        ? chatTask.task
        : undefined;
  const delivery = task?.deliveries.at(-1);
  const detailTab = selectedTab ?? (delivery && task?.stage === "review" ? "delivery" : "progress");
  const taskRevision = task && { taskId: task.id, revision: task.revision };
  const detailOpen = !!taskId && !personalTask;
  const hasParent = parentTasks.length > 0;
  const inPage = !!form || detailOpen;
  useEffect(() => {
    if (Platform.OS === "web" && visible && inPage) {
      document.getElementById("member-team-page-heading")?.focus({ preventScroll: true });
    }
  }, [visible, inPage, taskId, form]);
  function scrollToTop() {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }
  function showTask(id: string, tab?: DetailTab, cached?: RemoteCollaborationTask) {
    setTaskId(id);
    setDetail(cached);
    setDetailError("");
    setTaskLoading(!!id && !cached);
    setError("");
    setSelectedTab(tab);
    setComment("");
    scrollToTop();
  }
  function openTask(id: string) {
    setParentTasks(detailOpen ? [...parentTasks, { id: taskId, tab: detailTab, detail }] : []);
    showTask(id);
  }
  function backFromTask() {
    const parent = parentTasks.at(-1);
    if (!parent && chatTask) {
      chatTask.onBack();
      return;
    }
    setParentTasks(parentTasks.slice(0, -1));
    showTask(parent?.id ?? "", parent?.tab, parent?.detail);
  }
  function closePage() {
    if (busy) return;
    if (form) cancelForm();
    else backFromTask();
  }
  useBrowserOverlayBack(visible && inPage, closePage, busy || hasParent || (!!form && detailOpen));
  useEffect(() => {
    if (Platform.OS !== "android" || !visible || !inPage) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      closePage();
      return true;
    });
    return () => listener.remove();
  });
  function selectTeam(id: string) {
    setTeamId(id);
    setOffset(0);
    setTaskId("");
    setParentTasks([]);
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
    clearPersonalTask?.();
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
  async function enterExecution(id: string | undefined) {
    if (!id || !openExecution || commandDisabled || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await openExecution(id);
    } catch (error) {
      if (active.current) setError(connectionMessage((error as Error).message));
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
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
      if (command.action === "comment") setComment("");
      if (form) scrollToTop();
      setForm(undefined);
      clearPersonalTask?.();
      if (command.action === "create-team" || command.action === "join") selectTeam(receipt.teamId);
      if (command.action === "leave-team") selectTeam("");
      if (command.action === "create-task" && receipt.taskId) openTask(receipt.taskId);
      if (command.action === "delete-task") {
        backFromTask();
      }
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
    },
  ) => (
    <Action
      title={label}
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
  const status = (stage: CollaborationStage, assignee?: string) => (
    <Text style={[s.status, stage === "done" && s.completedStatus]}>
      {stageName(stage, assignee)}
    </Text>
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
      {!!(detailError || error) && (
        <Text accessibilityRole="alert" style={s.error}>
          {detailError || error}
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
    (!form.member ||
      eligible.some(({ id }) => id === values.assignee && id !== form.excludeMember)) &&
    (form.fields ?? []).every(({ key, optional }) => optional || values[key]?.trim());
  const roster = eligible
    .filter(({ id }) => id !== form?.excludeMember)
    .map(({ id, name }) => ({ value: id, label: name }));
  let content: ReactNode;
  let footerActions: ReactNode;
  let header = listHeader;
  if (form) {
    header = (
      <MobilePageHeader
        title={form.heading}
        titleId="member-team-page-heading"
        leading={{
          icon: "chevron-back",
          label: localize("返回", "Back"),
          onPress: closePage,
          disabled: busy,
        }}
      />
    );
    content = (
      <>
        {form.description && <Text style={s.muted}>{form.description}</Text>}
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
          {!!(detailError || error) &&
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
  } else if (detailOpen) {
    const offered = task?.stage === "offered";
    const assigned = task?.assignee === memberId;
    const working =
      task?.stage === "ready" || task?.stage === "running" || task?.stage === "clarify";
    const writable = !!task && !task.summaryOnly && task.stage !== "done";
    const executionId = detail && detail.task.id === task?.id ? detail.localId : undefined;
    const people = new Map<string, string[]>();
    if (task) {
      people.set(task.assignee, [localize("执行人", "Assignee")]);
      const roles = [
        [task.assigner, localize("分派人", "Assigned by")],
        [task.reviewer, localize("验收人", "Reviewer")],
      ];
      for (const [id, role] of roles) {
        if (id) people.set(id, [...(people.get(id) ?? []), role]);
      }
    }
    const classification =
      task && [...new Set([task.group, task.type].filter(Boolean))].join(" · ");
    if (detailTab === "discussion" && writable && taskRevision) {
      const label = localize("发起讨论", "Start discussion");
      footerActions = button(
        label,
        () =>
          textForm(label, localize("讨论内容", "Discussion"), 8000, (text) => ({
            action: "discuss",
            title: Array.from(text).slice(0, 80).join(""),
            text,
            anchor: "task",
            blocking: false,
            ...taskRevision,
          })),
        true,
        commandDisabled,
        "chatbubble-outline",
      );
    }
    const progress = task?.progress?.trim();
    const events = detailTab === "progress" ? (task?.events.slice(-12).reverse() ?? []) : [];
    const updateProgress =
      task && taskRevision && writable && assigned && working
        ? button(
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
            { quiet: true },
          )
        : null;
    header = (
      <MobilePageHeader
        title={localize("任务详情", "Task details")}
        titleId="member-team-page-heading"
        leading={{
          icon: "chevron-back",
          label: hasParent
            ? localize("返回上级任务", "Back to parent task")
            : chatTask
              ? localize("返回群聊", "Back to team chat")
              : localize("返回团队任务", "Back to team tasks"),
          onPress: closePage,
          disabled: busy,
        }}
        actions={syncButton}
      />
    );
    content = (
      <>
        {feedback}
        {connected &&
          taskLoading &&
          loadingIndicator(localize("正在读取任务详情", "Reading task details"))}
        {task && taskRevision && (
          <>
            <View style={s.overview}>
              <View style={s.titleRow}>
                <View style={s.grow}>{heading(task.title)}</View>
                {status(task.stage, task.assignee)}
              </View>
              <View style={s.metadata}>
                {Array.from(people, ([id, roles]) => (
                  <View key={id} style={s.roleMember}>
                    {memberIdentity(id, roles.join(" · "))}
                  </View>
                ))}
              </View>
              {!!classification && <Text style={s.muted}>{classification}</Text>}
              {!!task.instruction && (
                <Text selectable style={s.body}>
                  {task.instruction}
                </Text>
              )}
              {task.summaryOnly && (
                <Text style={s.muted}>
                  {localize(
                    "任务参与人可以查看进展、交付、评论和讨论。",
                    "Task participants can view progress, deliveries, comments and discussions.",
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
              {writable && assigned && (offered || openExecution) && (
                <View style={s.actions}>
                  {offered
                    ? button(
                        localize("接收任务", "Accept task"),
                        () => void runCommand({ action: "accept", ...taskRevision }),
                        true,
                        commandDisabled,
                        "checkmark",
                        { pending: busy },
                      )
                    : button(
                        localize("执行任务", "Open execution"),
                        () => void enterExecution(executionId),
                        true,
                        commandDisabled || !executionId,
                        "arrow-forward-outline",
                      )}
                  {offered &&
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
                </View>
              )}
              {(() => {
                const children = detail?.children ?? [];
                const actions = collaborationAssignmentActions(
                  task,
                  memberId ?? "",
                  !!children.length,
                  children.some(({ stage }) => stage !== "done"),
                );
                if (!actions.assign && !actions.withdraw && !actions.delete) return null;
                const label = task.assignee
                  ? localize("转派任务", "Reassign task")
                  : localize("分派任务", "Assign task");
                return (
                  <View style={s.actions}>
                    {actions.assign &&
                      button(
                        label,
                        () =>
                          showForm({
                            heading: label,
                            description: task.assignee
                              ? localize(
                                  "原执行人的分派将被撤回，新的执行人需要接收任务。",
                                  "The previous assignment will be withdrawn. The new assignee will receive the task.",
                                )
                              : undefined,
                            member: true,
                            excludeMember: task.assignee,
                            openedRevision: task.revision,
                            submit: label,
                            command: ({ assignee }) => ({
                              action: "assign",
                              assignee,
                              ...taskRevision,
                            }),
                          }),
                        false,
                        commandDisabled,
                      )}
                    {actions.withdraw &&
                      button(
                        localize("撤回分派", "Withdraw assignment"),
                        () =>
                          showForm({
                            heading: localize("撤回分派", "Withdraw assignment"),
                            description: localize(
                              "任务将回到未分派状态。原执行人同步后会移除这项分派。",
                              "The task will become unassigned. The previous assignee will lose the assignment after syncing.",
                            ),
                            openedRevision: task.revision,
                            submit: localize("确认撤回", "Confirm withdrawal"),
                            command: () => ({ action: "withdraw", ...taskRevision }),
                          }),
                        false,
                        commandDisabled,
                      )}
                    {actions.delete &&
                      button(
                        localize("删除任务", "Delete task"),
                        () =>
                          showForm({
                            heading: localize("删除任务", "Delete task"),
                            description: localize(
                              "任务及其分派将从团队移除。已生成的文件和执行会话仍保存在原节点。",
                              "The task and assignment will be removed from the team. Existing files and execution conversations stay on their original computer.",
                            ),
                            destructive: true,
                            openedRevision: task.revision,
                            submit: localize("确认删除", "Confirm deletion"),
                            command: () => ({
                              action: "delete-task",
                              teamId: task.teamId,
                              ...taskRevision,
                            }),
                          }),
                        false,
                        commandDisabled,
                      )}
                  </View>
                );
              })()}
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
                    { value: "comment", label: localize("评论", "Comments") },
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
                      {progress && (
                        <View style={s.progressNote}>
                          <View style={s.progressHeader}>
                            <Text accessibilityRole="header" style={s.sectionHeading}>
                              {localize("进展说明", "Progress note")}
                            </Text>
                            {updateProgress}
                          </View>
                          <Text selectable style={s.body}>
                            {progress}
                          </Text>
                        </View>
                      )}
                      {(events.length > 0 || !progress) && (
                        <View style={s.activity}>
                          <View style={s.progressHeader}>
                            {events.length ? (
                              <Text accessibilityRole="header" style={s.sectionHeading}>
                                {localize("任务动态", "Activity")}
                              </Text>
                            ) : (
                              <Text style={s.muted}>
                                {localize("暂无进展记录", "No progress recorded yet")}
                              </Text>
                            )}
                            {!progress && updateProgress}
                          </View>
                          {events.map((event, index) => (
                            <View key={event.id} style={s.eventRow}>
                              <View style={s.eventTrack} aria-hidden>
                                {index < events.length - 1 && <View style={s.eventLine} />}
                                <View style={[s.eventDot, index === 0 && s.latestEventDot]} />
                              </View>
                              <View
                                style={[
                                  s.eventContent,
                                  index < events.length - 1 && s.eventSpacing,
                                ]}
                              >
                                <Text style={s.eventText}>{event.text}</Text>
                                <View style={s.eventByline}>
                                  {memberIdentity(event.author, undefined, true)}
                                  {!!event.at && Number.isFinite(event.at) && (
                                    <Text style={s.eventMeta}>
                                      {new Date(event.at).toLocaleString(
                                        mobileLanguage.getLocale(),
                                        {
                                          month: "numeric",
                                          day: "numeric",
                                          hour: "2-digit",
                                          minute: "2-digit",
                                        },
                                      )}
                                    </Text>
                                  )}
                                </View>
                              </View>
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
                  {detailTab === "comment" && (
                    <>
                      {task.comments?.map((message) => (
                        <View key={message.id} style={s.message}>
                          {memberIdentity(message.author)}
                          <Text selectable style={s.body}>
                            {message.text}
                          </Text>
                        </View>
                      ))}
                      <FieldInput
                        accessibilityLabel={localize("评论内容", "Comment")}
                        placeholder={localize(
                          "写下对这项任务的反馈…",
                          "Leave feedback on this task…",
                        )}
                        value={comment}
                        onChangeText={setComment}
                        editable={!commandDisabled}
                        maxLength={teamTaskCommentLimit}
                        multiline
                      />
                      <View style={s.actions}>
                        {button(
                          localize("发送评论", "Post comment"),
                          () =>
                            void runCommand({
                              action: "comment",
                              taskId: task.id,
                              text: comment.trim(),
                            }),
                          false,
                          commandDisabled || !comment.trim(),
                        )}
                      </View>
                    </>
                  )}
                  {detailTab === "discussion" && (
                    <>
                      {!task.threads.length && (
                        <Text style={s.empty}>{localize("暂无讨论", "No discussion yet")}</Text>
                      )}
                      {task.threads.map((thread, index) => (
                        <View key={thread.id} style={[s.thread, index > 0 && s.threadDivider]}>
                          {!thread.messages[0]?.text.startsWith(thread.title) && (
                            <Text style={s.label}>{thread.title}</Text>
                          )}
                          {thread.messages.map((message) => (
                            <View key={message.id} style={s.message}>
                              {memberIdentity(message.author)}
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
                            !thread.chatMessageId &&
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
                    disabled={busy}
                    onPress={() => openTask(child.id)}
                  >
                    <Text style={[s.rowTitle, s.grow]}>{child.title}</Text>
                    {status(child.stage, child.assignee)}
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
    if (page?.enabled) {
      footerActions = (
        <>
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
        </>
      );
    }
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
              {button(localize("取消", "Cancel"), () => clearPersonalTask?.())}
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
                      <View style={s.eventByline}>
                        {memberIdentity(entry.assignee, undefined, true)}
                        {!!(entry.group || entry.type) && (
                          <Text style={s.muted}>{entry.group || entry.type}</Text>
                        )}
                      </View>
                    </View>
                    {status(entry.stage, entry.assignee)}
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
        {page?.enabled &&
          team &&
          team.members.find(({ id }) => id === memberId)?.role !== "owner" && (
            <View style={s.leaveTeamAction}>
              {button(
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
  return (
    <View style={s.viewport}>
      {header}
      {notices}
      <ScrollView
        ref={scrollRef}
        testID="mobile-task-list"
        contentContainerStyle={[s.scrollContent, inPage && s.detailContent]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={s.root}>{content}</View>
      </ScrollView>
      {footerActions && (
        <MobileTaskFooter pageInset={pageInset} contentStyle={s.footer}>
          <View style={[s.actions, s.footerActions]}>{footerActions}</View>
        </MobileTaskFooter>
      )}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  viewport: { flex: 1, minHeight: 0 },
  scrollContent: { paddingHorizontal: 4, paddingBottom: 20 },
  detailContent: { paddingTop: 12 },
  root: { gap: 12, width: "100%", maxWidth: 640, alignSelf: "center" },
  heading: { fontSize: 19, fontWeight: "700", lineHeight: 26, color: colors.text },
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
  metadata: { flexDirection: "row", flexWrap: "wrap", columnGap: 10, rowGap: 8 },
  roleMember: { flexBasis: 112, flexGrow: 1, flexShrink: 1, minWidth: 0, maxWidth: "100%" },
  identity: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "100%",
  },
  identityCopy: { minWidth: 0, flexShrink: 1 },
  identityRole: { fontSize: 11, lineHeight: 15, color: colors.secondary },
  panel: { gap: 12 },
  panelBar: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 },
  progressNote: {
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: colors.canvas,
  },
  activity: { gap: 6, paddingHorizontal: 4 },
  progressHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 8,
  },
  sectionHeading: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: colors.text },
  thread: { gap: 6 },
  threadDivider: {
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  footer: {
    paddingHorizontal: 4,
    paddingVertical: 6,
  },
  footerActions: {
    width: "100%",
    maxWidth: 640,
    alignSelf: "center",
    justifyContent: "flex-end",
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
    top: 10,
    bottom: -16,
    width: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
  },
  eventDot: {
    height: 8,
    width: 8,
    borderRadius: 4,
    marginTop: 6,
    borderWidth: 1,
    borderColor: colors.secondary,
    backgroundColor: colors.surface,
  },
  latestEventDot: { backgroundColor: colors.secondary },
  eventContent: { flex: 1, minWidth: 0, gap: 2 },
  eventSpacing: { paddingBottom: 6 },
  eventText: { fontSize: 14, lineHeight: 20, color: colors.text },
  eventByline: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 },
  eventMeta: { fontSize: 12, lineHeight: 17, color: colors.secondary },
  formChoices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choiceField: { flexGrow: 1, flexBasis: 128, minWidth: 0 },
  formActions: { justifyContent: "flex-end", paddingTop: 4 },
  leaveTeamAction: {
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
