import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  type TextInput,
  View,
} from "react-native";
import * as Crypto from "expo-crypto";
import {
  collaborationAssignmentActions,
  memberTeamTaskPageSize,
  readTeamDeliveryFile,
  teamDeliveryFileName,
  teamTaskCommentLimit,
  teamTaskCommentThreads,
  type CollaborationCommandInput,
  type CollaborationDeliveryDraft,
  type CollaborationDeliveryFilePage,
  type CollaborationTask,
  type CollaborationTeam,
  type CollaborationStage,
  type CollaborationTaskFilter,
  type CollaborationTaskSummary,
  type RemoteCollaborationPage,
  type RemoteCollaborationReceipt,
  type RemoteCollaborationTask,
  type TeamTaskComment,
} from "@lumo/protocol/team-collaboration";
import { teamChatTextLimit, type TeamChatUpload } from "@lumo/protocol/team-chat";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { connection } from "./connection";
import { Action, Pressable } from "./MobileControls";
import { FieldInput } from "./MobileFormControls";
import Ionicons from "./MobileIcon";
import { MobilePageHeader } from "./MobilePageHeader";
import { MobileTaskFooter } from "./MobileTaskFooter";
import { TeamMemberAvatar } from "./TeamMemberAvatar";
import { TeamChatAttachment } from "./TeamChatAttachment";
import { pickTeamChatFiles, submitTeamCommentWithImages } from "./team-chat";
import { connectionMessage, localize, mobileLanguage } from "./mobile-copy";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";
import { PreferenceSelect } from "./PreferenceSelect";
import { MobileTabs } from "./MobileTabs";
import { FileTypeIcon } from "./FileTypeIcon";
import { useBrowserOverlayBack } from "./navigation";
import { MobileActionSheet } from "./MobileActionSheet";
import { TaskLoadError } from "./TaskLoadState";
import { MobileEmptyState } from "./MobileEmptyState";
import { compactControl } from "./mobile-control-size";

type DetailTab = "progress" | "delivery" | "comment" | "discussion";
type IconName = React.ComponentProps<typeof Ionicons>["name"];

type Form = {
  heading: string;
  sheet?: boolean;
  focusFirstField?: boolean;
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
  openedRevision?: number | null;
};

export function memberTeamTaskStageName(stage: CollaborationStage, assignee?: string) {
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

function taskAssignment({ assignee, assigner }: CollaborationTaskSummary, memberId?: string) {
  if (!assignee) return { label: localize("分派人", "Assigned by"), person: assigner };
  if (memberId && assignee === memberId) {
    if (assigner === memberId)
      return { label: localize("自行分派", "Self-assigned"), person: memberId };
    return { label: localize("分派给我", "To me"), person: assigner };
  }
  if (memberId && assigner === memberId)
    return { label: localize("我分派的", "By me"), person: assignee };
  return { label: localize("执行人", "Assignee"), person: assignee };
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
  openDiscussion,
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
  openDiscussion?: (teamId: string, messageId: string) => void;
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
  const [listError, setListError] = useState("");
  const [selectedTab, setSelectedTab] = useState<DetailTab>();
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentImages, setCommentImages] = useState<Record<string, TeamChatUpload[]>>({});
  const [pickingCommentImages, setPickingCommentImages] = useState(false);
  const [replyIds, setReplyIds] = useState<Record<string, string>>({});
  const [commentError, setCommentError] = useState("");
  const commentInput = useRef<TextInput>(null);
  const sheetInput = useRef<TextInput>(null);
  const [syncing, setSyncing] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const syncPending = useRef(false);
  const active = useRef(true);
  const locked = useRef(false);
  const pickingImages = useRef(false);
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
    if (replacingPage) {
      setListError("");
      setInitialLoading(!page);
    }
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
      setListError("");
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
        setListError((error as Error).message);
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
  const memberProfile = (id: string) => {
    const profile = team?.members.find((item) => item.id === id);
    const fullProfile = memberProfiles?.find((item) => item.id === id);
    const name =
      profile?.name ||
      fullProfile?.name ||
      (id ? localize("团队成员", "Team member") : localize("未分派", "Unassigned"));
    return { name, avatar: profile?.avatar ?? fullProfile?.avatar };
  };
  const memberIdentity = (
    id: string,
    role?: string,
    { compact = false, paired = false }: { compact?: boolean; paired?: boolean } = {},
  ) => {
    const { name, avatar } = memberProfile(id);
    return (
      <View style={[s.identity, paired && s.assignmentMember]}>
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
  const detailTab =
    task?.summaryOnly && selectedTab === "delivery"
      ? "progress"
      : (selectedTab ?? (delivery && task?.stage === "review" ? "delivery" : "progress"));
  const taskRevision = task && { taskId: task.id, revision: task.revision };
  const detailOpen = !!taskId && !personalTask;
  const hasParent = parentTasks.length > 0;
  const pageForm = !!form && !form.sheet;
  const inPage = pageForm || detailOpen;
  useEffect(() => {
    if (Platform.OS === "web" && visible && inPage) {
      document.getElementById("member-team-page-heading")?.focus({ preventScroll: true });
    }
  }, [visible, inPage, taskId, pageForm]);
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
    setCommentError("");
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
    if (pageForm) cancelForm();
    else backFromTask();
  }
  useBrowserOverlayBack(
    visible && inPage,
    closePage,
    busy || hasParent || (pageForm && detailOpen),
  );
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
    setListError("");
    scrollToTop();
  }
  function showForm(next: Form) {
    setValues(next.initial ?? {});
    if (!next.sheet) scrollToTop();
    setSelectedArtifacts(next.artifacts?.map(({ id }) => id) ?? []);
    setForm({ ...next, openedRevision: next.openedRevision === null ? null : task?.revision });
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
    if (!form?.sheet) scrollToTop();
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
    const postingComment = command.action === "comment" || command.action === "reply-comment";
    if (postingComment) setCommentError("");
    const key = JSON.stringify([command, localId]);
    const commandId =
      lastCommand.current?.key === key ? lastCommand.current.id : Crypto.randomUUID();
    lastCommand.current = { key, id: commandId };
    try {
      const withImages = postingComment && !!command.images?.length;
      const receipt = withImages
        ? await submitTeamCommentWithImages(deviceId, { ...command, commandId })
        : await connection.requestToDevice<RemoteCollaborationReceipt>(
            deviceId,
            "member_teams_command",
            { request: { ...command, commandId }, localId },
          );
      if (!active.current) return;
      lastCommand.current = undefined;
      if (command.action === "deliver") setSelectedTab("delivery");
      if (postingComment) {
        const sentDraft = JSON.stringify([
          command.taskId,
          command.action === "reply-comment" ? command.replyTo : "",
        ]);
        setCommentDrafts((current) => {
          const next = { ...current };
          delete next[sentDraft];
          return next;
        });
        setCommentImages((current) => {
          const next = { ...current };
          delete next[sentDraft];
          return next;
        });
        setReplyIds((current) => ({ ...current, [command.taskId]: "" }));
        if (withImages) setChange((value) => value + 1);
      }
      if (pageForm) scrollToTop();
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
      if (active.current) {
        const message = connectionMessage((error as Error).message);
        if (postingComment) setCommentError(message);
        else setError(message);
      }
    } finally {
      locked.current = false;
      if (active.current) {
        setBusy(false);
        setChange((value) => value + 1);
      }
    }
  }

  async function addCommentImages(key: string, existing: TeamChatUpload[]) {
    if (pickingImages.current || locked.current) return;
    pickingImages.current = true;
    setPickingCommentImages(true);
    setCommentError("");
    try {
      const images = await pickTeamChatFiles(existing, true);
      if (active.current) setCommentImages((current) => ({ ...current, [key]: images }));
    } catch (error) {
      if (active.current) setCommentError(connectionMessage((error as Error).message));
    } finally {
      pickingImages.current = false;
      if (active.current) setPickingCommentImages(false);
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
      sheet: true,
      focusFirstField: true,
      submit: heading,
      fields: [
        join
          ? {
              key: "code",
              label: localize("团队邀请码", "Team invitation code"),
              limit: 4096,
              multiline: true,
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
    options: { initial?: string; optional?: boolean } = {},
  ) {
    showForm({
      heading,
      fields: [{ key: "text", label, limit, multiline: true, optional: options.optional }],
      submit: heading,
      initial: options.initial ? { text: options.initial } : undefined,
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
  const status = (
    stage: CollaborationStage,
    assignee?: string,
    placement: "row" | "inline" = "row",
  ) => {
    const label = memberTeamTaskStageName(stage, assignee);
    const inline = placement === "inline";
    // Native text needs word joiners to keep the status together when the title wraps.
    const text = inline && Platform.OS !== "web" ? Array.from(label).join("\u2060") : label;
    return (
      <Text
        style={[
          s.status,
          inline ? s.inlineStatus : s.rowStatus,
          stage === "done" && s.completedStatus,
        ]}
      >
        {inline ? `\u00a0\u00a0${text}\u00a0\u00a0` : text}
      </Text>
    );
  };
  const taskTitle = (
    { title, stage, assignee }: Pick<CollaborationTaskSummary, "title" | "stage" | "assignee">,
    placement: "card" | "detail" = "card",
  ) => (
    <Text
      accessibilityRole={placement === "detail" ? "header" : undefined}
      accessibilityLabel={
        placement === "detail" ? `${title}, ${memberTeamTaskStageName(stage, assignee)}` : undefined
      }
      textBreakStrategy="simple"
      style={placement === "detail" ? s.heading : s.taskCardTitle}
    >
      {title}
      {"\u00a0\u2060"}
      {status(stage, assignee, "inline")}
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
      {!!(detailError || error || listError) && (
        <Text accessibilityRole="alert" style={s.error}>
          {detailError || error || connectionMessage(listError)}
        </Text>
      )}
      {connected && !!page?.error && <Text style={s.muted}>{connectionMessage(page.error)}</Text>}
    </>
  );
  const taskChanged =
    typeof form?.openedRevision === "number" && form.openedRevision !== task?.revision;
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
  const formFields = form && (
    <>
      {form.description && <Text style={s.muted}>{form.description}</Text>}
      {form.fields?.map((field, index) => (
        <View key={field.key} style={s.field}>
          <Text style={s.label}>
            {field.label}
            {field.optional && <Text style={s.muted}>{localize("（可选）", " (optional)")}</Text>}
          </Text>
          <FieldInput
            accessibilityLabel={field.label}
            autoFocus={form.focusFirstField && index === 0}
            inputRef={form.focusFirstField && index === 0 ? sheetInput : undefined}
            placeholder={
              field.key === "code" ? localize("粘贴邀请码", "Paste invitation code") : undefined
            }
            value={values[field.key] ?? ""}
            editable={!commandDisabled}
            maxLength={field.limit}
            multiline={field.multiline}
            style={form.sheet && field.multiline ? s.sheetEditor : undefined}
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
      {!form.sheet && feedback}
      {taskChanged && (
        <Text accessibilityRole="alert" style={s.error}>
          {localize(
            "任务已更新，请返回详情核对后重新打开操作。",
            "This task changed. Review its details before reopening this action.",
          )}
        </Text>
      )}
    </>
  );
  const formActions = form && (
    <View style={[s.actions, s.formActions, form.sheet && s.sheetActions]}>
      {button(localize("取消", "Cancel"), cancelForm, false, false, undefined, { quiet: true })}
      {!form.sheet &&
        !!(detailError || error) &&
        !!taskId &&
        button(localize("刷新任务", "Refresh task"), () => void load(true), false, !connected)}
      {button(
        form.submit,
        () =>
          void runCommand(
            form.command(
              Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()])),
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
  );
  let content: ReactNode;
  let footerActions: ReactNode;
  let commentDock: ReactNode;
  let header = listHeader;
  if (form && pageForm) {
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
        {formFields}
        {formActions}
      </>
    );
  } else if (detailOpen) {
    const offered = task?.stage === "offered";
    const assigned = task?.assignee === memberId;
    const working =
      task?.stage === "ready" || task?.stage === "running" || task?.stage === "clarify";
    const writable = !!task && !task.summaryOnly && task.stage !== "done";
    const executionId = detail && detail.task.id === task?.id ? detail.localId : undefined;
    const reviewer = task?.reviewer === task?.assigner ? undefined : task?.reviewer;
    const assigneeRole = localize("执行人", "Assignee");
    const reviewerRole = localize("验收人", "Reviewer");
    const classification =
      task && [...new Set([task.group, task.type].filter(Boolean))].join(" · ");
    const discussionLabel = localize("发起讨论", "Start discussion");
    const discussionTitleLimit = 200;
    const startDiscussion =
      detailTab === "discussion" &&
      taskRevision &&
      button(
        discussionLabel,
        () =>
          showForm({
            heading: discussionLabel,
            description: localize(
              "话题会发布到该团队的群聊。",
              "The topic will be posted to the team chat.",
            ),
            sheet: true,
            openedRevision: null,
            fields: [
              {
                key: "title",
                label: localize("话题标题", "Topic title"),
                limit: discussionTitleLimit,
              },
              {
                key: "text",
                label: localize("话题说明", "Topic details"),
                limit: teamChatTextLimit - discussionTitleLimit - 2,
                multiline: true,
                optional: true,
              },
            ],
            submit: localize("发布话题", "Post topic"),
            command: ({ title, text }) => ({
              action: "discuss-in-chat",
              taskId: taskRevision.taskId,
              title,
              text: text ?? "",
              blocking: false,
            }),
          }),
        true,
        commandDisabled,
        "chatbubble-outline",
      );
    const progress = task?.progress?.trim();
    const events = detailTab === "progress" ? (task?.events.slice(-12).reverse() ?? []) : [];
    const comments = task?.comments ?? [];
    const commentsById = new Map(comments.map((entry) => [entry.id, entry]));
    const reply = commentsById.get(replyIds[taskId]);
    const replyingTo = reply ? memberProfile(reply.author).name : undefined;
    const draftKey = JSON.stringify([taskId, reply?.id ?? ""]);
    const comment = commentDrafts[draftKey] ?? "";
    const images = commentImages[draftKey] ?? [];
    function showComment(entry: TeamTaskComment, nested = false) {
      const { name, avatar } = memberProfile(entry.author);
      const target = entry.replyTo ? commentsById.get(entry.replyTo) : undefined;
      const time = new Date(entry.at);
      return (
        <View key={entry.id} style={s.commentEntry}>
          <TeamMemberAvatar name={name} avatar={avatar} size={nested ? 24 : 32} />
          <View style={s.commentBody}>
            <View style={s.commentMeta}>
              <Text style={s.label}>{name}</Text>
              {target && (
                <Text style={s.muted}>
                  {localize("回复 {1}", "Replied to {1}", memberProfile(target.author).name)}
                </Text>
              )}
              {Number.isFinite(time.getTime()) && entry.at > 0 && (
                <Text style={s.identityRole}>
                  {time.toLocaleString(mobileLanguage.getLocale(), {
                    month: "short",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </Text>
              )}
            </View>
            {!!entry.text && (
              <Text selectable style={s.body}>
                {entry.text}
              </Text>
            )}
            {task &&
              entry.attachments?.map((file, index) => (
                <TeamChatAttachment
                  key={index}
                  deviceId={deviceId}
                  teamId={task.teamId}
                  taskId={task.id}
                  messageId={entry.id}
                  file={file}
                  index={index}
                  confirmed
                  connected={connected}
                  nearViewport
                  onDownloadError={setCommentError}
                />
              ))}
            <Pressable
              style={s.commentReplyButton}
              accessibilityRole="button"
              accessibilityLabel={localize("回复 {1} 的评论", "Reply to comment by {1}", name)}
              disabled={commandDisabled}
              onPress={() => {
                setReplyIds((current) => ({ ...current, [taskId]: entry.id }));
                setCommentError("");
                commentInput.current?.focus();
              }}
            >
              <Text style={s.muted}>{localize("回复", "Reply")}</Text>
            </Pressable>
          </View>
        </View>
      );
    }
    if (task && detailTab === "comment") {
      const commentDisabled =
        commandDisabled || pickingCommentImages || (!comment.trim() && !images.length);
      commentDock = (
        <>
          {replyingTo && (
            <View style={s.replyContext}>
              <Text style={[s.muted, s.grow]} numberOfLines={1}>
                {localize("正在回复 {1}", "Replying to {1}", replyingTo)}
              </Text>
              <Action
                title={localize("取消回复", "Cancel reply")}
                icon="close"
                iconOnly
                plain
                disabled={busy}
                onPress={() => {
                  setReplyIds((current) => ({ ...current, [taskId]: "" }));
                  setCommentError("");
                }}
              />
            </View>
          )}
          {!!commentError && (
            <Text accessibilityRole="alert" style={s.error}>
              {commentError}
            </Text>
          )}
          {images.map(({ name }, index) => (
            <View key={index} style={s.replyContext}>
              <Ionicons name="image-outline" size={16} color={colors.secondary} />
              <Text style={[s.muted, s.grow]} numberOfLines={1}>
                {name}
              </Text>
              <Action
                title={localize("移除 {1}", "Remove {1}", name)}
                icon="close"
                iconOnly
                plain
                disabled={busy || pickingCommentImages}
                onPress={() =>
                  setCommentImages((current) => ({
                    ...current,
                    [draftKey]: images.filter((_, item) => item !== index),
                  }))
                }
              />
            </View>
          ))}
          <View style={s.commentComposer}>
            {memberId && (
              <View style={s.commentComposerAvatar}>
                <TeamMemberAvatar {...memberProfile(memberId)} size={28} />
              </View>
            )}
            <View style={s.commentEditorSlot}>
              <FieldInput
                inputRef={commentInput}
                accessibilityLabel={localize("评论内容", "Comment")}
                placeholder={
                  replyingTo
                    ? localize("回复 {1}…", "Reply to {1}…", replyingTo)
                    : localize("写下对这项任务的反馈…", "Leave feedback on this task…")
                }
                value={comment}
                onChangeText={(text) =>
                  setCommentDrafts((current) => ({ ...current, [draftKey]: text }))
                }
                editable={connected && !busy}
                maxLength={teamTaskCommentLimit}
                maxContentHeight={104}
                multiline
              />
            </View>
            <Action
              title={localize("添加图片", "Add images")}
              icon="image-outline"
              iconOnly
              plain
              disabled={commandDisabled || pickingCommentImages}
              onPress={() => void addCommentImages(draftKey, images)}
            />
            <Action
              title={localize("发送", "Send")}
              accessibilityLabel={
                reply ? localize("发送回复", "Post reply") : localize("发送评论", "Post comment")
              }
              secondary={commentDisabled}
              disabled={commentDisabled}
              onPress={() => {
                const input = {
                  taskId: task.id,
                  text: comment.trim(),
                  ...(images.length ? { images } : {}),
                };
                void runCommand(
                  reply
                    ? { action: "reply-comment", replyTo: reply.id, ...input }
                    : { action: "comment", ...input },
                );
              }}
            />
          </View>
        </>
      );
    }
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
                { initial: task.progress },
              ),
            false,
            commandDisabled,
            "create-outline",
            { quiet: true },
          )
        : null;
    const submitDelivery =
      writable &&
      assigned &&
      working &&
      button(
        localize("提交交付", "Submit delivery"),
        () => void openDelivery(),
        true,
        commandDisabled,
        "arrow-up-outline",
        { pending: busy },
      );
    const emptyTab =
      (detailTab === "progress" && !progress && !events.length) ||
      (detailTab === "delivery" && !delivery) ||
      (detailTab === "comment" && !comments.length) ||
      (detailTab === "discussion" && !task?.threads.length);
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
              {taskTitle(task, "detail")}
              {!!classification && <Text style={s.muted}>{classification}</Text>}
              <View style={s.assignmentFlow}>
                {!!task.assigner && (
                  <>
                    {memberIdentity(task.assigner, localize("分派人", "Assigned by"), {
                      paired: true,
                    })}
                    <Ionicons
                      name="arrow-forward-outline"
                      size={18}
                      color={colors.secondary}
                      aria-hidden
                    />
                  </>
                )}
                {memberIdentity(
                  task.assignee,
                  reviewer && reviewer === task.assignee
                    ? `${assigneeRole} · ${reviewerRole}`
                    : assigneeRole,
                  { paired: !!task.assigner },
                )}
              </View>
              {!!reviewer && reviewer !== task.assignee && memberIdentity(reviewer, reviewerRole)}
              {!!task.instruction && (
                <View style={s.instruction}>
                  <Text style={s.sectionHeading}>{localize("任务要求", "Task instructions")}</Text>
                  <Text selectable style={s.body}>
                    {task.instruction}
                  </Text>
                </View>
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
            <View style={s.detailTabRow}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={s.detailTabs}
                keyboardShouldPersistTaps="handled"
              >
                <MobileTabs<DetailTab>
                  id="member-team-detail"
                  label={localize("任务详情", "Task details")}
                  panelId="member-team-detail-panel"
                  tabs={(
                    [
                      { value: "progress", label: localize("进展", "Progress") },
                      { value: "delivery", label: localize("交付", "Delivery") },
                      { value: "comment", label: localize("评论", "Comments") },
                      { value: "discussion", label: localize("讨论", "Discussion") },
                    ] as const
                  ).filter(({ value }) => value !== "delivery" || !task.summaryOnly)}
                  value={detailTab}
                  onChange={(tab) => {
                    if (tab !== "comment") commentInput.current?.blur();
                    setSelectedTab(tab);
                  }}
                  variant="segmented"
                />
              </ScrollView>
              {startDiscussion}
            </View>
            <View
              nativeID="member-team-detail-panel"
              role="tabpanel"
              aria-labelledby={`member-team-detail-${detailTab}`}
              style={[s.panel, emptyTab && s.emptyPanel]}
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
                  {!progress && !events.length && (
                    <MobileEmptyState
                      icon="time-outline"
                      title={localize("暂无进展记录", "No progress recorded yet")}
                      action={updateProgress && <View>{updateProgress}</View>}
                    />
                  )}
                  {events.length > 0 && (
                    <View style={s.activity}>
                      <View style={s.progressHeader}>
                        <Text accessibilityRole="header" style={s.sectionHeading}>
                          {localize("任务动态", "Activity")}
                        </Text>
                        {!progress && updateProgress}
                      </View>
                      {events.map((event, index) => (
                        <View key={event.id} style={s.eventRow}>
                          <View style={s.eventTrack} aria-hidden>
                            {index < events.length - 1 && <View style={s.eventLine} />}
                            <View style={[s.eventDot, index === 0 && s.latestEventDot]} />
                          </View>
                          <View
                            style={[s.eventContent, index < events.length - 1 && s.eventSpacing]}
                          >
                            <Text style={s.eventText}>{event.text}</Text>
                            <View style={s.eventByline}>
                              {memberIdentity(event.author, undefined, { compact: true })}
                              {!!event.at && Number.isFinite(event.at) && (
                                <Text style={s.eventMeta}>
                                  {new Date(event.at).toLocaleString(mobileLanguage.getLocale(), {
                                    month: "numeric",
                                    day: "numeric",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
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
                  {!delivery ? (
                    <MobileEmptyState
                      icon="document-text-outline"
                      title={localize("暂无交付", "No deliveries yet")}
                      action={submitDelivery && <View>{submitDelivery}</View>}
                    />
                  ) : (
                    submitDelivery && <View style={s.panelBar}>{submitDelivery}</View>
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
                            { optional: true },
                          ),
                        true,
                        commandDisabled,
                        "checkmark",
                      )}
                    </View>
                  )}
                </>
              )}
              {detailTab === "comment" &&
                (comments.length ? (
                  teamTaskCommentThreads(comments).map(({ comment: top, replies }) => (
                    <View key={top.id} style={s.commentThread}>
                      {showComment(top)}
                      {!!replies.length && (
                        <View style={s.commentReplies}>
                          {replies.map((reply) => showComment(reply, true))}
                        </View>
                      )}
                    </View>
                  ))
                ) : (
                  <MobileEmptyState
                    icon="chatbubble-outline"
                    title={localize("暂无评论", "No comments yet")}
                  />
                ))}
              {detailTab === "discussion" && (
                <>
                  {!task.threads.length && (
                    <MobileEmptyState
                      icon="chatbubbles-outline"
                      title={localize("暂无讨论", "No discussion yet")}
                      description={localize(
                        "发起的话题会出现在团队群聊。",
                        "New topics appear in the team chat.",
                      )}
                    />
                  )}
                  {task.threads.map((thread) => {
                    const topicId = thread.chatMessageId;
                    const author = thread.messages[0]?.author;
                    if (topicId) {
                      return (
                        <Pressable
                          key={thread.id}
                          accessibilityRole="button"
                          accessibilityLabel={localize(
                            "在群聊中查看话题 {1}",
                            "View topic in team chat: {1}",
                            thread.title,
                          )}
                          disabled={!openDiscussion}
                          style={s.topic}
                          onPress={() => openDiscussion?.(task.teamId, topicId)}
                        >
                          <View style={s.topicIcon} aria-hidden>
                            <Ionicons name="chatbubbles-outline" size={19} color={colors.accent} />
                          </View>
                          <View style={[s.grow, s.stack]}>
                            <Text style={s.label}>{thread.title}</Text>
                            {author && <Text style={s.muted}>{memberProfile(author).name}</Text>}
                          </View>
                          <Ionicons name="chevron-forward" size={16} color={colors.secondary} />
                        </Pressable>
                      );
                    }
                    return (
                      <View key={thread.id} style={s.thread}>
                        <Text style={s.muted}>{localize("历史讨论", "Past discussion")}</Text>
                        {!thread.messages[0]?.text.startsWith(thread.title) && (
                          <Text style={s.label}>{thread.title}</Text>
                        )}
                        {thread.messages.map((message) => (
                          <View key={message.id} style={s.stack}>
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
                      </View>
                    );
                  })}
                </>
              )}
            </View>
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
            "enter-outline",
          )}
          {button(
            localize("创建团队", "Create team"),
            () => membership("create-team"),
            true,
            commandDisabled,
            "add-outline",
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
                setListError("");
                setFilter(value);
                setOffset(0);
              }}
            />
            <View
              nativeID="member-team-list"
              role="tabpanel"
              aria-labelledby={`member-team-filter-${filter}`}
              style={!page.tasks.length && s.emptyPanel}
            >
              {scope !== loadedScope &&
                connected &&
                !listError &&
                loadingIndicator(localize("正在读取团队任务", "Reading team tasks"))}
              {scope === loadedScope && !page.tasks.length && (
                <MobileEmptyState
                  icon="file-tray-outline"
                  title={localize("这里还没有任务", "No tasks here yet")}
                />
              )}
              {scope === loadedScope && (
                <View style={s.taskCards}>
                  {page.tasks.map((entry) => {
                    const assignment = taskAssignment(entry, memberId);
                    const person = assignment.person ? memberProfile(assignment.person) : undefined;
                    const classification = entry.group || entry.type;
                    return (
                      <Pressable
                        key={entry.id}
                        accessibilityRole="button"
                        accessibilityLabel={[
                          entry.title,
                          memberTeamTaskStageName(entry.stage, entry.assignee),
                          assignment.label,
                          person?.name,
                          classification,
                        ]
                          .filter(Boolean)
                          .join(", ")}
                        style={s.taskCard}
                        onPress={() => openTask(entry.id)}
                      >
                        {taskTitle(entry)}
                        <View style={s.taskCardFooter}>
                          <View style={s.taskCardAssignment}>
                            <Text style={s.taskCardDirection}>{assignment.label}</Text>
                            {person && (
                              <View style={s.taskCardPerson}>
                                <TeamMemberAvatar {...person} size={20} />
                                <Text style={s.taskCardName} numberOfLines={1}>
                                  {person.name}
                                </Text>
                              </View>
                            )}
                          </View>
                          <Ionicons name="chevron-forward" size={15} color={colors.secondary} />
                        </View>
                        {!!classification && (
                          <Text style={s.identityRole} numberOfLines={1}>
                            {classification}
                          </Text>
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              )}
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
            <MobileEmptyState
              icon="people-outline"
              title={localize("加入一个团队", "Join a team")}
              description={localize(
                "用成员发给你的邀请码加入。",
                "Use an invitation code from a team member.",
              )}
            />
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
      </>
    );
  }
  const listedTasksUnavailable = !page || switchingTeam || scope !== loadedScope;
  const blockedError = pageForm
    ? ""
    : detailOpen
      ? !task && detailError
      : listedTasksUnavailable && listError;
  const retryRead = () => {
    if (!detailOpen) {
      void load();
      return;
    }
    setDetailError("");
    setTaskLoading(true);
    setChange((value) => value + 1);
  };
  return (
    <KeyboardAvoidingView
      style={s.viewport}
      behavior={commentDock && Platform.OS === "ios" ? "padding" : undefined}
    >
      {header}
      {notices}
      {blockedError ? (
        <TaskLoadError message={blockedError} retry={retryRead} disabled={!connected} />
      ) : (
        <ScrollView
          ref={scrollRef}
          testID="mobile-task-list"
          contentContainerStyle={[s.scrollContent, inPage && s.detailContent]}
          keyboardShouldPersistTaps="handled"
        >
          <View style={s.root}>{content}</View>
        </ScrollView>
      )}
      {commentDock && (
        <MobileTaskFooter pageInset={pageInset} contentStyle={s.commentFooter}>
          {commentDock}
        </MobileTaskFooter>
      )}
      {footerActions && (
        <MobileTaskFooter pageInset={pageInset} contentStyle={s.footer}>
          <View style={[s.actions, s.footerActions]}>{footerActions}</View>
        </MobileTaskFooter>
      )}
      {visible && form?.sheet && (
        <MobileActionSheet
          title={form.heading}
          onClose={cancelForm}
          onShow={
            form.focusFirstField && Platform.OS !== "web"
              ? () => sheetInput.current?.focus()
              : undefined
          }
          error={error || undefined}
          busy={busy}
          footer={formActions}
        >
          <View style={s.sheetFields}>{formFields}</View>
        </MobileActionSheet>
      )}
    </KeyboardAvoidingView>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  viewport: { flex: 1, minHeight: 0 },
  scrollContent: { flexGrow: 1, paddingHorizontal: 4, paddingBottom: 20 },
  detailContent: { paddingTop: 12, paddingBottom: 24 },
  root: { flexGrow: 1, gap: 12, width: "100%", maxWidth: 640, alignSelf: "center" },
  heading: {
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 27,
    color: colors.text,
    ...(Platform.OS === "web" && { lineBreak: "strict" }),
  },
  label: { fontSize: 13, fontWeight: "600", color: colors.text },
  body: { fontSize: 15, lineHeight: 23, color: colors.text },
  muted: { fontSize: 13, lineHeight: 19, color: colors.secondary },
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
  overview: {
    gap: 12,
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 14,
    backgroundColor: colors.canvas,
  },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  assignmentFlow: { flexDirection: "row", alignItems: "center", gap: 10 },
  assignmentMember: { maxWidth: "50%" },
  instruction: {
    gap: 4,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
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
  detailTabRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  detailTabs: { flex: 1, minWidth: 0 },
  panel: { gap: 12 },
  emptyPanel: { flexGrow: 1 },
  panelBar: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 },
  topic: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 62,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    ...(Platform.OS === "web" && { outlineColor: colors.inputBorder, outlineOffset: -2 }),
  },
  topicIcon: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.brandSoft,
  },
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
  thread: {
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  commentThread: {
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  commentEntry: { flexDirection: "row", alignItems: "flex-start", gap: 9 },
  commentBody: { flex: 1, minWidth: 0, gap: 3 },
  commentMeta: { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", gap: 6 },
  commentReplies: {
    marginLeft: 41,
    gap: 4,
    paddingLeft: 10,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.border,
  },
  commentReplyButton: {
    minHeight: compactControl.targetSize,
    alignSelf: "flex-start",
    justifyContent: "center",
    paddingRight: 12,
  },
  commentFooter: { paddingHorizontal: 4, paddingVertical: 8 },
  replyContext: { flexDirection: "row", alignItems: "center", gap: 8 },
  commentComposer: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  commentEditorSlot: {
    flex: 1,
    minWidth: 0,
    minHeight: compactControl.targetSize,
    justifyContent: "center",
  },
  commentComposerAvatar: { height: compactControl.targetSize, justifyContent: "center" },
  footer: {
    paddingHorizontal: 4,
    paddingVertical: 8,
  },
  footerActions: {
    width: "100%",
    maxWidth: 640,
    alignSelf: "center",
    justifyContent: "flex-end",
  },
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
  sheetFields: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 14, gap: 12 },
  sheetEditor: { minHeight: 104 },
  sheetActions: { paddingHorizontal: 16, paddingVertical: 8 },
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
  rowTitle: { fontSize: 15, lineHeight: 21, color: colors.text, fontWeight: "600" },
  taskCards: { gap: 8 },
  taskCard: {
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: colors.surface,
    ...(Platform.OS === "web" && { outlineColor: colors.inputBorder, outlineOffset: -2 }),
  },
  taskCardTitle: {
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
    fontWeight: "600",
    ...(Platform.OS === "web" && { lineBreak: "strict" }),
  },
  taskCardFooter: { flexDirection: "row", alignItems: "center", gap: 8 },
  taskCardAssignment: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  taskCardDirection: { fontSize: 12, lineHeight: 17, color: colors.secondary },
  taskCardPerson: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 },
  taskCardName: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text,
    fontWeight: "500",
  },
  status: {
    fontSize: 12,
    color: colors.secondary,
    backgroundColor: colors.brandSoft,
    fontWeight: "600",
  },
  inlineStatus: {
    ...(Platform.OS === "web" && {
      whiteSpace: "nowrap",
      paddingVertical: 2,
      borderRadius: 5,
      lineHeight: 16,
    }),
  },
  rowStatus: {
    maxWidth: "42%",
    flexShrink: 0,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    lineHeight: 16,
  },
  completedStatus: { color: colors.text, backgroundColor: colors.mintSoft },
}));
