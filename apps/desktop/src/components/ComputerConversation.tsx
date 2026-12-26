import { useConversationShareMode } from "../lib/conversation-share-mode";
import { MessageHistory } from "./MessageHistory";
import {
  ConversationComposerArea,
  ConversationComposerFrame,
  ConversationModePicker,
  ConversationTimeline,
  ConversationWelcome,
} from "./ConversationLayout";
import { ConversationTaskReview } from "./ConversationTaskReview";
import { ConversationSourceScope } from "../lib/conversation-source";
import { ConversationSessionScope } from "../lib/conversation-scope";
import { useConversationTaskReview } from "../lib/conversation-task-review";
import { useComputerSessionSource } from "../lib/computer-session-source";
import {
  ComposerContexts,
  ContextPicker,
  PermissionPicker,
  type ContextKind,
} from "./ComposerControls";
import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button, Empty, MessageFeedback, Textarea, message } from "@lumo/ui";
import { ComposerAttachmentList, useComposerFiles } from "@lumo/ui/composer";
import { validateComposerFiles } from "@lumo/ui/composer-files";
import { ArrowLeft, FileText, FolderOpen, GitBranch, Loader2, Monitor } from "lucide-react";
import type { MobileSession, RemoteComposerCatalog } from "@lumo/protocol/remote-types";
import type { LumoWork } from "@lumo/protocol/lumo";
import { devices } from "../lib/devices";
import { desktop, errorText } from "../lib/bridge";
import { readLocalComposerFile, pickLocalComposerFiles } from "../lib/composer-local-files";
import { useComposerDropZone } from "../lib/use-composer-drop-zone";
import { browserReferenceFile } from "../lib/composer-browser-reference";
import { useHub } from "../lib/store";
import { useConversationScroll } from "../lib/use-conversation-scroll";
import type { Message, PermissionMode } from "../lib/types";
import type { MentionCandidate } from "../lib/mention-suggestions";
import { computerObjectId } from "../lib/computer-identity";
import {
  computerName,
  computerRequest,
  leaveComputerSession,
  markComputerSessionViewed,
  openComputerSession,
  refreshComputerIndex,
  useComputerWorkspace,
  useComputerConnection,
  setComputerScope,
  type ComputerSessionTarget,
} from "../lib/computer-workspace";
import {
  computerDraft,
  updateComputerDraft,
  useComputerDrafts,
  refreshComputerConversation,
  reconcileComputerMessage,
  retryComputerMessage,
  sendComputerMessage,
} from "../lib/computer-conversation";
import { ApprovalCard } from "./ApprovalCard";
import { ComposerSurface, ComposerSendButton } from "./ComposerSurface";
import { VoiceButton } from "./VoiceInput";
import { useComposerVoice } from "../lib/use-composer-voice";
import { RichEditor, type RichEditorHandle } from "./RichEditor";
import { Select } from "./Select";
import { ComposerAddMenu, ComposerToolbarLayout } from "./ConversationComposerToolbar";
import { ComputerModelPicker } from "./ComputerModelPicker";
import { ComputerSessionInfo } from "./ComputerSessionInfo";
import { ImagePreviewDialog } from "./ImagePreviewDialog";
import { Modal } from "./Modal";
import { QueueTray } from "./TaskTray";
import { LumoTasks } from "./LumoTasks";
import { useLumoReceipts } from "../lib/lumo-work-host";
import { openMessageSideChat } from "./MessageSelection";
import { TextReferences } from "./TextReferences";
import type { TextReference } from "../lib/text-references";
import "./computer-workspace.less";

export { useComputerConnection } from "../lib/computer-workspace";

function approvalMessage(message: MobileSession["messages"][number]): Message {
  return {
    id: message.id,
    role: message.role === "user" ? "user" : "assistant",
    name: message.name || "执行助手",
    time: message.time,
    runId: message.runId,
    blocks: [],
    approval: message.approval
      ? {
          ...message.approval,
          id: message.approval.id || message.id,
          question: !!message.approval.question,
          title: message.approval.title || "操作审批",
          input: {
            ...message.approval.input,
            ...(message.approval.command ? { command: message.approval.command } : {}),
          },
        }
      : undefined,
  };
}

function ComputerDraftEditor({
  draftKey,
  ...props
}: Omit<ComponentProps<typeof RichEditor>, "value"> & { draftKey: string }) {
  const text = useComputerDrafts((state) => state.drafts[draftKey]?.text || "");
  return <RichEditor {...props} value={text} />;
}

function ComputerProjectBranch({
  deviceId,
  sessionId,
  online,
  busy,
}: {
  deviceId: string;
  sessionId: string;
  online: boolean;
  busy: boolean;
}) {
  const [branch, setBranch] = useState<string>();
  useEffect(() => {
    if (!online) return;
    let active = true;
    let reading = false;
    const refresh = async () => {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const info = await computerRequest<{ repository: boolean; branch?: string | null }>(
          deviceId,
          "get_project_git",
          { sessionId, branchOnly: true },
        );
        if (active) setBranch(info.repository ? info.branch || "分离的 HEAD" : undefined);
      } catch {
        // Keep the last branch for this session until the connection recovers.
      } finally {
        reading = false;
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [deviceId, sessionId, online, busy]);
  if (!branch) return null;
  return (
    <span className="project-button project-git-branch" title={`当前分支 ${branch}`}>
      <GitBranch size={14} aria-hidden="true" />
      <span>{branch}</span>
    </span>
  );
}

export function ComputerConversation({
  target,
  embedded = false,
  sideChat = false,
  inert = false,
}: {
  target: ComputerSessionTarget;
  embedded?: boolean;
  sideChat?: boolean;
  inert?: boolean;
}) {
  const { deviceId } = target;
  const share = useConversationShareMode(target.sessionId, deviceId);
  const draftSessionId = target.sessionId || `new:${target.workspaceId || ""}`;
  const connection = useComputerConnection(deviceId);
  const restricted =
    connection?.status === "connected" &&
    connection.snapshot.capabilities?.includes("approval_only_v1");
  const name = computerName(deviceId);
  const summary = useComputerWorkspace((state) =>
    state.indexes[deviceId]?.items.find((item) => item.id === target.sessionId),
  );
  const managedComputer = useComputerWorkspace((state) =>
    state.computers.some((item) => item.id === deviceId),
  );
  const knownComputer = managedComputer && connection?.authorization !== "revoked";
  const online = knownComputer && connection?.status === "connected";
  const sourceSnapshot = knownComputer ? connection?.snapshot : undefined;
  const session = knownComputer
    ? sourceSnapshot?.sessions.find((item) => item.id === target.sessionId)
    : undefined;
  const browsingScope = useComputerWorkspace((state) => state.scopes.sessions);
  const [initialDraft] = useState(() => computerDraft(deviceId, draftSessionId));
  const draftKey = computerObjectId(deviceId, draftSessionId);
  const draft = useComputerDrafts(
    useShallow((state) => {
      const current = state.drafts[draftKey] || initialDraft;
      return {
        files: current.files,
        hasText: !!current.text.trim(),
        pending: current.pending,
        stop: current.stop,
        textReferences: current.textReferences,
        upload: current.upload,
      };
    }),
  );
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const [notReceived, setNotReceived] = useState(false);
  const keepParentSelected =
    sideChat || (embedded && !!sourceSnapshot?.capabilities?.includes("lumo"));
  const source = useComputerSessionSource(deviceId, target.sessionId, keepParentSelected);
  const showFiles = () => {
    if (embedded) openComputerSession(deviceId, target.sessionId);
    useHub.getState().update({ tool: "files", page: "workbench", pluginId: "", pluginSurface: "" });
  };
  const [catalog, setCatalog] = useState<RemoteComposerCatalog>();
  const [contextKind, setContextKind] = useState<ContextKind | null>(null);
  const [draftContexts, setDraftContexts] = useState<string[]>([]);
  const contextEnabled = !!sourceSnapshot?.capabilities?.includes("session_context");
  const contextIds = target.sessionId ? session?.contextIds || [] : draftContexts;
  const contextResources = (catalog?.mentions || []).flatMap<{
    id: string;
    name: string;
    kind: ContextKind;
  }>(({ id, name, kind }) =>
    id.startsWith("resource:") && (kind === "skill" || kind === "rule" || kind === "knowledge")
      ? [{ id: id.slice("resource:".length), name, kind }]
      : [],
  );
  const [draftMode, setDraftMode] = useState<"single" | "team">("single");
  const [workspaceId, setWorkspaceId] = useState(target.workspaceId || "");
  const [agentId, setAgentId] = useState("");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>("ask");
  const canConfigureReasoning = sourceSnapshot?.capabilities?.includes("session_reasoning");
  const [model, setModel] = useState<{
    nativeModel?: string;
    profileId: string;
    reasoningEffort?: string;
  }>({
    profileId: "",
  });
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyTop = useRef<HTMLDivElement>(null);
  const historyRequest = useRef<Promise<boolean> | undefined>(undefined);
  const [loading, setLoading] = useState(!!target.sessionId);
  const [queueEdit, setQueueEdit] = useState<{ id: string; revision: number; text: string }>();
  const operating = useRef(false);
  const layout = useConversationScroll(
    computerObjectId(deviceId, target.sessionId),
    source?.session.messages,
  );
  const capturedTarget = useRef(target);
  capturedTarget.current = target;
  const conversationRef = useRef<HTMLElement>(null);
  const editorRef = useRef<RichEditorHandle>(null);
  useEffect(() => {
    if (!sideChat) return;
    const frame = requestAnimationFrame(() => editorRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [sideChat]);
  const { files, setFiles, importing, addFiles, pickFiles, fileInput } = useComposerFiles(
    setError,
    initialDraft.files,
    {
      ...(desktop ? { readPath: readLocalComposerFile, pickPaths: pickLocalComposerFiles } : {}),
      onAdded: (added) => {
        const files = [...computerDraft(deviceId, draftSessionId).files, ...added];
        validateComposerFiles(files);
        updateComputerDraft(deviceId, draftSessionId, { files });
        return files;
      },
    },
  );
  const { dragging: fileDrop, ...fileDropHandlers } = useComposerDropZone(conversationRef, {
    onFiles: addFiles,
    onError: setError,
    onFocus: () => editorRef.current?.focus(),
    enabled: knownComputer,
  });
  const sending = !!draft.upload?.active || pending === "send" || pending === "retry";
  const sendNeedsReconciliation = !!draft.pending && !sending;
  const isLumo = session?.kind === "lumo";
  const hasLumoWork =
    isLumo ||
    sourceSnapshot?.sessions.some(
      (item) => item.lumoDelegation?.parentSessionId === target.sessionId,
    );
  const lumoSupported = sourceSnapshot?.capabilities?.includes("lumo");
  const workScope = computerObjectId(deviceId, target.sessionId);
  const [workError, setWorkError] = useState<{ scope: string; message: string }>();
  const lumoWorkError = workError?.scope === workScope ? workError.message : "";
  useEffect(() => {
    if (!knownComputer || !online || !hasLumoWork || !lumoSupported || !target.sessionId) return;
    let disposed = false;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const page = await computerRequest<{ items: LumoWork[] }>(deviceId, "lumo_work_list", {
          parentId: target.sessionId,
        });
        if (!disposed) {
          useLumoReceipts.setState((state) =>
            JSON.stringify(state.byParent[workScope]) === JSON.stringify(page.items)
              ? state
              : { byParent: { ...state.byParent, [workScope]: page.items } },
          );
          setWorkError(undefined);
        }
      } catch (error) {
        if (!disposed) setWorkError({ scope: workScope, message: errorText(error) });
      } finally {
        refreshing = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [deviceId, hasLumoWork, knownComputer, lumoSupported, online, target.sessionId, workScope]);
  const picker = useRef(pickFiles);
  picker.current = pickFiles;
  const fileAdder = useRef(addFiles);
  fileAdder.current = addFiles;
  useEffect(() => {
    const add = () => {
      if (knownComputer && (!embedded || conversationRef.current?.contains(document.activeElement)))
        void picker.current();
    };
    const reference = (event: Event) => {
      if (!knownComputer || embedded) return;
      fileAdder.current([
        browserReferenceFile((event as CustomEvent<import("./Browser").BrowserReference>).detail),
      ]);
      editorRef.current?.focus();
    };
    window.addEventListener("lumo:add-source", add);
    window.addEventListener("lumo:browser-reference", reference);
    return () => {
      window.removeEventListener("lumo:add-source", add);
      window.removeEventListener("lumo:browser-reference", reference);
    };
  }, [knownComputer, embedded]);
  const patchDraft = (update: Parameters<typeof updateComputerDraft>[2]) =>
    updateComputerDraft(deviceId, draftSessionId, update);
  const references = draft.textReferences || [];
  const addReference = (reference: TextReference) => {
    const latest = computerDraft(deviceId, draftSessionId);
    patchDraft({ textReferences: [...(latest.textReferences || []), reference] });
    editorRef.current?.focus();
  };
  const synchronizedFiles = useRef(initialDraft.files);
  useEffect(() => {
    if (draft.files !== synchronizedFiles.current) {
      synchronizedFiles.current = draft.files;
      setFiles(draft.files);
    } else if (files !== synchronizedFiles.current) {
      synchronizedFiles.current = files;
      updateComputerDraft(deviceId, draftSessionId, { files });
    }
  }, [deviceId, draftSessionId, files, draft.files]);
  const update = useCallback(async () => {
    if (target.sessionId)
      return refreshComputerConversation(deviceId, target.sessionId, keepParentSelected);
  }, [deviceId, keepParentSelected, target.sessionId]);
  const viewing = !inert && !share?.preview && !share?.draft.published;
  useEffect(() => {
    let active = true;
    if (!online || !target.sessionId) {
      setLoading(false);
      return;
    }
    let viewed: MobileSession | undefined;
    const acknowledge = () => {
      if (viewing && !document.hidden && viewed?.messageView === "full")
        markComputerSessionViewed(deviceId, target.sessionId, viewed.result);
    };
    if (viewing) document.addEventListener("visibilitychange", acknowledge);
    setLoading(true);
    void update()
      .then(
        (session) => {
          if (!active) return;
          setError("");
          viewed = session;
          acknowledge();
        },
        (error) => {
          if (active) setError(errorText(error));
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", acknowledge);
    };
  }, [deviceId, online, update, target.sessionId, viewing]);
  useEffect(() => {
    let active = true;
    if (!online) {
      setCatalog(undefined);
      return;
    }
    const selectedAgent = session?.agentId || agentId;
    if (!selectedAgent) return;
    void computerRequest<RemoteComposerCatalog>(deviceId, "composer_catalog", {
      sessionId: target.sessionId || undefined,
      agentId: selectedAgent,
      workspaceId: session?.workspaceId || workspaceId,
    }).then(
      (value) => {
        if (active) setCatalog(value);
      },
      () => {
        if (active) setCatalog(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [
    online,
    deviceId,
    target.sessionId,
    session?.agentId,
    session?.workspaceId,
    agentId,
    workspaceId,
  ]);
  const busy = !!session?.busy || ["thinking", "approval"].includes(session?.status || "");
  const capable = !!sourceSnapshot?.capabilities?.includes("desktop_workspace_v1");
  const taskReview = useConversationTaskReview(
    target.sessionId,
    deviceId,
    knownComputer && capable,
  );
  const hasInput = draft.hasText || !!(files.length || references.length);
  const canSend =
    online &&
    capable &&
    !pending &&
    !sending &&
    !importing &&
    !draft.pending &&
    hasInput &&
    !!(target.sessionId || agentId);
  const showStop = pending === "stop" || (busy && !sending && !canSend);
  const stopLabel = draft.stop ? "停止待确认" : "停止执行";
  const sendTitle = sending
    ? "正在发送…"
    : importing
      ? "正在读取附件…"
      : busy
        ? "追加到执行电脑的队列"
        : "发送任务";
  const queueActions = sourceSnapshot?.capabilities?.includes("desktop_queue_tray_v1");
  const queued = session?.queuedMessages || [];
  const perform = async (label: string, action: () => Promise<void>, reportToVoice = false) => {
    if (operating.current) {
      if (reportToVoice) throw Error("已有操作正在进行，请稍后发送。");
      return;
    }
    operating.current = true;
    setPending(label);
    setError("");
    try {
      await action();
    } catch (error) {
      if (reportToVoice) throw error;
      setError(errorText(error));
    } finally {
      operating.current = false;
      setPending("");
    }
  };
  const askInSideChat = (reference: TextReference) =>
    void perform("side-chat", async () => {
      if (!online || !capable || !session) return;
      const active = useComputerWorkspace.getState().active;
      const page = useHub.getState().page;
      const parentId =
        page === "workbench" && active?.deviceId === deviceId && active.sessionId
          ? active.sessionId
          : session.id;
      const openParent =
        active?.deviceId !== deviceId || active.sessionId !== parentId || page !== "workbench";
      const created = await computerRequest<{ id: string }>(deviceId, "new_session", {
        clientSessionId: reference.id,
        workspaceId: session.workspaceId,
        agentId: session.agentId,
        providerInstanceId: session.providerInstanceId,
        nativeModel: session.nativeModel,
        profileId: session.profileId,
        reasoningEffort: session.reasoningEffort,
        permissionMode: session.permissionMode,
        sideOf: session.id,
      });
      updateComputerDraft(deviceId, created.id, { textReferences: [reference] });
      if (openParent || !sourceSnapshot?.capabilities?.includes("text_references"))
        await refreshComputerConversation(deviceId, parentId).catch(() => {});
      if (useComputerWorkspace.getState().active !== active || useHub.getState().page !== page)
        return;
      if (openParent) openComputerSession(deviceId, parentId);
      openMessageSideChat(
        reference,
        computerObjectId(deviceId, parentId),
        computerObjectId(deviceId, created.id),
      );
    });
  const sendDraft = async (voiceSubmission = false) => {
    const draft = computerDraft(deviceId, draftSessionId);
    if (
      !online ||
      !capable ||
      inert ||
      !!session?.archivedAt ||
      importing ||
      draft.upload?.active ||
      draft.pending ||
      !(draft.text.trim() || files.length || references.length)
    ) {
      if (voiceSubmission) throw Error("暂时无法发送到执行电脑。识别文字已保留。");
      return;
    }
    let sessionId = target.sessionId;
    if (!sessionId) {
      if (!agentId) throw Error("请选择这台电脑上的执行器。");
      const clientSessionId = draft.creationId || crypto.randomUUID();
      patchDraft({ creationId: clientSessionId });
      const created = await computerRequest<{ id: string }>(deviceId, "new_session", {
        workspaceId,
        agentId,
        ...model,
        ...(contextEnabled && { contextIds }),
        clientSessionId,
        mode: draftMode,
        permissionMode,
      });
      sessionId = created.id;
      updateComputerDraft(deviceId, sessionId, {
        ...computerDraft(deviceId, draftSessionId),
        files,
      });
      updateComputerDraft(deviceId, draftSessionId, {
        text: "",
        mentionIds: [],
        files: [],
        textReferences: undefined,
        creationId: undefined,
      });
      const active = useComputerWorkspace.getState().active;
      if (
        !embedded &&
        active?.deviceId === deviceId &&
        active.sessionId === target.sessionId &&
        active.workspaceId === target.workspaceId &&
        useHub.getState().page === "workbench"
      )
        openComputerSession(deviceId, sessionId);
    }
    await sendComputerMessage(
      deviceId,
      sessionId,
      undefined,
      {
        text: draft.text,
        mentionIds: draft.mentionIds,
        files,
        textReferences: references,
      },
      keepParentSelected,
    );
    if (capturedTarget.current.sessionId === target.sessionId)
      setFiles(computerDraft(deviceId, sessionId).files);
    void refreshComputerIndex(deviceId, true);
  };
  const canDictate =
    online &&
    capable &&
    !inert &&
    !share?.preview &&
    (!target.sessionId || (!!session && !session.archivedAt));
  const dictation = useComposerVoice(draftKey, canDictate, {
    read: () => computerDraft(deviceId, draftSessionId).text,
    write: (text) => patchDraft({ text }),
    submit: () => perform("send", () => sendDraft(true), true),
  });
  const send = () => {
    if (!dictation.sendIfRecording()) void perform("send", sendDraft);
  };
  const stop = () =>
    void perform("stop", async () => {
      if (!session?.executionToken) throw Error("请先刷新并核对当前执行状态。");
      patchDraft({ stop: { token: session.executionToken } });
      await computerRequest(deviceId, "stop_run", {
        sessionId: target.sessionId,
        executionToken: session.executionToken,
      });
      const current = await update();
      if (!current?.busy || current.executionToken !== session.executionToken) {
        patchDraft({ stop: undefined });
        message("原执行已结束。", "success");
      }
    });
  const reconcile = () =>
    void perform("reconcile", async () => {
      if (draft.pending) {
        const accepted = await reconcileComputerMessage(
          deviceId,
          target.sessionId,
          keepParentSelected,
        );
        setNotReceived(!accepted);
        setFiles(computerDraft(deviceId, target.sessionId).files);
        message(
          accepted
            ? "已核对：执行电脑已接收原消息。"
            : "执行电脑尚未接收原消息，可使用原消息标识重试。",
        );
      }
      if (draft.stop) {
        const state = await computerRequest<{ busy: boolean; executionToken: string }>(
          deviceId,
          "execution_state",
          { sessionId: target.sessionId },
        );
        if (!state.busy || state.executionToken !== draft.stop.token) {
          patchDraft({ stop: undefined });
          message("已核对：原执行已结束。", "success");
        } else message("原执行仍在运行，停止尚未确认。");
        await update();
      }
    });
  const messages =
    knownComputer && !(loading && session?.messageView === "preview")
      ? session?.messages || []
      : [];
  const pendingApprovals = session?.pendingApprovals || [];
  const members: MentionCandidate[] = (knownComputer ? catalog?.mentions || [] : []).map(
    (item) => ({
      ...item,
      kind: item.kind as MentionCandidate["kind"],
    }),
  );
  const approve = async (message: Message, allow: boolean, answer?: string) => {
    try {
      await computerRequest(deviceId, "respond_approval", {
        sessionId: target.sessionId,
        messageId: message.id,
        approvalId: message.approval?.id,
        allow,
        answer,
      });
    } finally {
      await update();
    }
  };
  const configure = (method: string, args: Record<string, unknown>) =>
    void perform("configure", async () => {
      const snapshot = await computerRequest<import("@lumo/protocol/remote-types").Snapshot>(
        deviceId,
        method,
        { sessionId: target.sessionId, ...args },
      );
      devices.updateSnapshotFor(deviceId, snapshot);
    });
  const setContexts = (ids: string[]) =>
    target.sessionId
      ? configure("set_session_context", { contextIds: ids })
      : setDraftContexts(ids);
  const contextDisabled =
    !online || !!pending || busy || !!session?.archivedAt || (!!target.sessionId && !session);
  const queueCommand = (action: string, args: Record<string, unknown> = {}) =>
    void perform(`queue-${action}`, async () => {
      await computerRequest(deviceId, "manage_queue", {
        sessionId: target.sessionId,
        action,
        ...args,
      });
      await update();
    });
  const before =
    !loading && (session?.messageTotal ?? 0) > messages.length ? messages[0]?.id : undefined;
  const { pause, scroll } = layout;
  const sessionId = target.sessionId;
  const readOlder = useCallback(() => {
    if (historyRequest.current) return historyRequest.current;
    const snapshot = devices.snapshotFor(deviceId)?.snapshot;
    const current = snapshot?.sessions.find((item) => item.id === sessionId);
    const oldest = current?.messages[0]?.id;
    if (!oldest || !current || (current.messageTotal ?? 0) <= current.messages.length)
      return Promise.resolve(false);
    // A short initial page can be at both ends of the viewport.
    pause();
    setHistoryLoading(true);
    const request = computerRequest<MobileSession>(deviceId, "message_history", {
      sessionId,
      before: oldest,
    })
      .then((previous) => {
        const snapshot = devices.snapshotFor(deviceId)?.snapshot;
        const current = snapshot?.sessions.find((item) => item.id === sessionId);
        if (!snapshot || !current) return false;
        if (current.messages[0]?.id !== oldest) return true;
        const ids = new Set(current.messages.map(({ id }) => id));
        const older = previous.messages.filter(({ id }) => !ids.has(id));
        if (!older.length) return false;
        devices.updateSnapshotFor(deviceId, {
          ...snapshot,
          sessions: snapshot.sessions.map((item) =>
            item === current ? { ...item, messages: [...older, ...item.messages] } : item,
          ),
        });
        return true;
      })
      .finally(() => {
        historyRequest.current = undefined;
        setHistoryLoading(false);
      });
    historyRequest.current = request;
    return request;
  }, [deviceId, pause, sessionId]);
  const readOlderForFind = useCallback(
    async (signal: AbortSignal) => {
      while (!signal.aborted) {
        const connection = devices.snapshotFor(deviceId);
        const current = connection?.snapshot.sessions.find((item) => item.id === sessionId);
        if (!current) return false;
        if ((current.messageTotal ?? 0) <= current.messages.length) return true;
        if (connection?.status !== "connected") return false;
        try {
          if (!(await readOlder())) return false;
        } catch {
          return false;
        }
      }
      return false;
    },
    [deviceId, readOlder, sessionId],
  );
  useEffect(() => {
    const top = historyTop.current;
    const viewport = scroll.current;
    if (!online || !before || !top || !viewport) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && !historyRequest.current)
          void readOlder().catch((error) => message(errorText(error), "error"));
      },
      { root: viewport },
    );
    observer.observe(top);
    return () => observer.disconnect();
  }, [before, online, readOlder, scroll]);
  const team = session?.teamRun;
  const welcome =
    online &&
    capable &&
    !loading &&
    (!target.sessionId || (!!session && !messages.length && !pendingApprovals.length));
  return (
    <ConversationSessionScope.Provider value={computerObjectId(deviceId, target.sessionId)}>
      <ConversationSourceScope.Provider value={source}>
        <section
          ref={conversationRef}
          inert={inert || share?.preview}
          {...fileDropHandlers}
          className={`conversation computer-remote-conversation${isLumo ? " lumo-conversation" : ""}${embedded ? " embedded-conversation" : ""}${welcome ? " is-empty" : ""}`}
          data-computer-id={deviceId}
          data-session-id={target.sessionId}
        >
          {embedded && (
            <div className="context-bar">
              <Monitor size={14} />
              <span>{name}</span>
              <Button
                className="plain"
                onClick={() => openComputerSession(deviceId, target.sessionId)}
              >
                打开原会话
              </Button>
              <Button className="plain icon-button" aria-label="文件与成果" onClick={showFiles}>
                <FileText size={14} />
              </Button>
            </div>
          )}
          {restricted && (
            <div className="computer-connection-notice" role="status">
              要使用会话和任务，请在被控电脑的设备设置中开启「允许 Lumo 远程连接」。
            </div>
          )}
          {!restricted && (!online || !knownComputer) && (
            <div className="computer-connection-notice" role="status">
              {knownComputer
                ? `${name} 暂时无法连接。${sourceSnapshot?.updated ? `以下为 ${new Date(sourceSnapshot!.updated).toLocaleTimeString("zh-CN")} 的记录，当前执行状态待核对。` : "连接后可读取完整会话。"}`
                : "电脑连接已移除或授权已失效，草稿仍保留在这台电脑。"}
              <div className="computer-notice-actions">
                {knownComputer && (
                  <Button
                    className="secondary"
                    onClick={() => void perform("connect", () => devices.reconnectDevice(deviceId))}
                  >
                    重新连接
                  </Button>
                )}
                {!embedded && (
                  <Button className="secondary" onClick={leaveComputerSession}>
                    <ArrowLeft size={14} />
                    返回本机会话
                  </Button>
                )}
              </div>
            </div>
          )}
          {!restricted && online && !capable && (
            <div className="computer-connection-notice">
              请更新 {name} 上的 Lumo，以使用完整会话索引、发送回执和远程跟进。
            </div>
          )}
          {(sendNeedsReconciliation || draft.stop) && (
            <div className="computer-connection-notice" role="status">
              {sendNeedsReconciliation
                ? "原消息的发送结果待核对。"
                : "停止请求尚未确认，原执行可能仍在运行。"}
              <div className="computer-notice-actions">
                <Button className="secondary" disabled={!online || !!pending} onClick={reconcile}>
                  核对原操作
                </Button>
                {sendNeedsReconciliation && notReceived && (
                  <Button
                    className="secondary"
                    disabled={!online || !!pending}
                    onClick={() =>
                      void perform("retry", async () => {
                        await retryComputerMessage(deviceId, target.sessionId, keepParentSelected);
                        setFiles(computerDraft(deviceId, target.sessionId).files);
                      })
                    }
                  >
                    重试原消息
                  </Button>
                )}
              </div>
            </div>
          )}
          {error && <MessageFeedback>{error}</MessageFeedback>}
          <div className="computer-remote-layout">
            <div className="computer-remote-main">
              {team && (
                <div className="computer-remote-queue">
                  <span>
                    团队协作 · {team.completedCount} / {team.taskCount} 项完成
                  </span>
                  {team.interaction && (
                    <div>
                      <p>{team.interaction.question}</p>
                      <QuestionAnswerFieldsRemote
                        key={team.interaction.id}
                        deviceId={deviceId}
                        sessionId={target.sessionId}
                        team={team}
                        disabled={!online || !!pending}
                        onDone={update}
                      />
                    </div>
                  )}
                  <Button
                    className="plain"
                    disabled={!online || !!pending}
                    onClick={() =>
                      void perform("team", async () => {
                        await computerRequest(deviceId, "manage_team", {
                          sessionId: target.sessionId,
                          teamId: team.id,
                          action: team.status === "paused" ? "resume" : "pause",
                        });
                        await update();
                      })
                    }
                  >
                    {team.status === "paused" ? "恢复团队执行" : "暂停后续任务"}
                  </Button>
                </div>
              )}
              <ConversationTimeline
                layout={layout}
                loading={loading}
                sessionId={target.sessionId}
                deviceId={deviceId}
              >
                {before && (
                  <div ref={historyTop} className="computer-history-top">
                    {historyLoading && (
                      <span role="status" aria-label="正在加载历史消息">
                        <Loader2 size={18} className="spin" aria-hidden="true" />
                      </span>
                    )}
                  </div>
                )}
                {loading && (
                  <div
                    className="computer-remote-loading"
                    role="status"
                    aria-live="polite"
                    aria-label={`正在读取 ${name} 的原会话`}
                  >
                    <div className="computer-remote-loading-content">
                      <Loader2 size={20} strokeWidth={1.5} className="spin" aria-hidden="true" />
                      <p>正在读取原会话</p>
                      <span>{name}</span>
                    </div>
                  </div>
                )}
                {welcome && (
                  <ConversationWelcome
                    lumo={isLumo}
                    mode={session?.mode || draftMode}
                    onChoose={(prompt) => {
                      const text = computerDraft(deviceId, draftSessionId).text;
                      patchDraft({ text: text.trim() ? `${text}\n\n${prompt}` : prompt });
                      requestAnimationFrame(() => editorRef.current?.focus());
                    }}
                  />
                )}
                {!loading && target.sessionId && !session && (
                  <Empty
                    title={summary?.name || "会话暂不可用"}
                    description="记录保留在执行电脑，连接后可重新读取。"
                  >
                    <Button
                      className="secondary"
                      disabled={!online}
                      onClick={() =>
                        void perform("refresh", async () => {
                          await update();
                        })
                      }
                    >
                      重新读取
                    </Button>
                  </Empty>
                )}
                {source && (messages.length > 0 || (!loading && pendingApprovals.length > 0)) && (
                  <MessageHistory
                    key={source.session.id}
                    session={source.session}
                    onReference={addReference}
                    onSideReference={askInSideChat}
                    sideDisabled={!online || !capable || !!pending}
                    readOlderForFind={readOlderForFind}
                    footer={pendingApprovals
                      .filter(
                        ({ messageId }) =>
                          !source.session.messages.some((entry) => entry.id === messageId),
                      )
                      .map(({ messageId, approval }) => (
                        <ApprovalCard
                          key={approval.id || messageId}
                          disabled={!online}
                          onRespond={approve}
                          message={approvalMessage({
                            id: messageId,
                            name: "执行助手",
                            role: "assistant",
                            text: "",
                            time: 0,
                            approval,
                          })}
                        />
                      ))}
                  />
                )}
              </ConversationTimeline>
              <ConversationComposerArea
                layout={layout}
                sessionId={target.sessionId}
                deviceId={deviceId}
                hasMessages={!!messages.length}
                busy={busy}
              >
                {!embedded &&
                  target.sessionId &&
                  browsingScope !== "all" &&
                  browsingScope !== deviceId &&
                  knownComputer && (
                    <div className="composer-changes-summary computer-scope-notice">
                      <span>此会话不在当前筛选中</span>
                      <Button
                        type="button"
                        className="plain"
                        onClick={() => {
                          setComputerScope("sessions", deviceId, { keepSession: true });
                          editorRef.current?.focus();
                        }}
                      >
                        显示所在电脑
                      </Button>
                    </div>
                  )}
                {knownComputer && hasLumoWork && <LumoTasks sessionId={workScope} />}
                {hasLumoWork && knownComputer && lumoWorkError && (
                  <MessageFeedback>{lumoWorkError}</MessageFeedback>
                )}
                <QueueTray
                  queued={queued.map((item) => ({
                    ...item,
                    text: item.text || item.attachments?.map((file) => file.name).join("、") || "",
                  }))}
                  count={session?.queueCount}
                  paused={session?.queuePaused}
                  detail={session?.queueDetail}
                  disabled={!online || !!pending}
                  editTitle="编辑队列任务"
                  onEdit={(item) =>
                    void perform("queue-read", async () => {
                      const result = await computerRequest<{ text: string }>(
                        deviceId,
                        "manage_queue",
                        {
                          sessionId: target.sessionId,
                          messageId: item.id,
                          revision: item.revision,
                          action: "read",
                        },
                      );
                      setQueueEdit({ id: item.id, revision: item.revision, text: result.text });
                    })
                  }
                  onSend={(item) =>
                    queueCommand("send", { messageId: item.id, revision: item.revision })
                  }
                  onRemove={(item) =>
                    queueCommand("remove", { messageId: item.id, revision: item.revision })
                  }
                  onResume={queueActions ? () => queueCommand("resume") : undefined}
                  onReorder={
                    queueActions && queued.length === session?.queueCount
                      ? (ordered) =>
                          queueCommand("reorder", {
                            order: ordered.map(({ id, revision }) => ({
                              messageId: id,
                              revision,
                            })),
                          })
                      : undefined
                  }
                />
                {session && taskReview && (
                  <ConversationTaskReview
                    item={taskReview}
                    disabled={!online || busy || !!pending || sending || !!draft.pending}
                  />
                )}
                <ConversationComposerFrame fileDrop={fileDrop}>
                  <div className="context-bar">
                    <ComputerSessionInfo target={target} name={name} />
                    <ConversationModePicker
                      mode={session?.mode || summary?.mode || draftMode}
                      disabled={!online || !!pending || busy || isLumo || !!session?.modeLocked}
                      teamDisabled={session?.mode !== "team" && !sourceSnapshot?.roles?.length}
                      onChange={(mode) =>
                        target.sessionId
                          ? configure("configure_session", { mode })
                          : setDraftMode(mode)
                      }
                    />
                    {target.sessionId ? (
                      <>
                        <span className="project-button">
                          <FolderOpen size={14} aria-hidden="true" />
                          {sourceSnapshot?.workspaces.find(
                            (workspace) => workspace.id === session?.workspaceId,
                          )?.name || "原会话项目"}
                        </span>
                        {session?.workspaceId && (
                          <ComputerProjectBranch
                            key={JSON.stringify([deviceId, target.sessionId, session.workspaceId])}
                            deviceId={deviceId}
                            sessionId={target.sessionId}
                            online={online}
                            busy={busy}
                          />
                        )}
                      </>
                    ) : (
                      <>
                        <Select
                          label="执行电脑的项目"
                          value={workspaceId}
                          disabled={!online || !!pending}
                          onValueChange={(value) => {
                            setWorkspaceId(value);
                            setDraftContexts([]);
                          }}
                          options={[
                            { value: "", label: "独立会话" },
                            ...(sourceSnapshot?.workspaces || []).map((workspace) => ({
                              value: workspace.id,
                              label: workspace.name,
                            })),
                          ]}
                        />
                      </>
                    )}
                  </div>
                  <ComposerSurface>
                    <TextReferences
                      references={references}
                      onRemove={(ids) => {
                        const latest = computerDraft(deviceId, draftSessionId);
                        patchDraft({
                          textReferences: latest.textReferences?.filter(
                            (reference) => !ids.includes(reference.id),
                          ),
                        });
                        editorRef.current?.focus();
                      }}
                    />
                    {contextEnabled && (
                      <ComposerContexts
                        ids={contextIds}
                        resources={contextResources}
                        disabled={contextDisabled}
                        onRemove={(id) => setContexts(contextIds.filter((entry) => entry !== id))}
                      />
                    )}
                    <ComposerAttachmentList
                      attachments={files}
                      importing={importing}
                      uploadProgress={draft.upload?.files}
                      removeDisabled={sending || !!draft.pending}
                      onRemove={(id) => setFiles((files) => files.filter((file) => file.id !== id))}
                      renderImage={(attachment) => (
                        <ImagePreviewDialog
                          name={attachment.name}
                          sessionId={target.sessionId || undefined}
                          trigger={
                            <button
                              type="button"
                              className="composer-image-trigger"
                              aria-label={`预览 ${attachment.name}`}
                            >
                              <img src={attachment.preview} alt="" />
                            </button>
                          }
                        >
                          <img src={attachment.preview} alt={attachment.name} />
                        </ImagePreviewDialog>
                      )}
                    />
                    <ComputerDraftEditor
                      ref={editorRef}
                      draftKey={draftKey}
                      label={`发给 ${name} 的消息`}
                      onChange={(text, mentionIds) => patchDraft({ text, mentionIds })}
                      onSubmit={send}
                      onFiles={addFiles}
                      placeholder={
                        !online
                          ? "可以先写下内容，连接后由你发送…"
                          : busy
                            ? "追加任务或补充要求…"
                            : isLumo
                              ? "告诉 Lumo 你的目标…"
                              : "描述任务，或继续这项工作…"
                      }
                      members={members}
                      commands={knownComputer ? catalog?.commands : undefined}
                      fileActionsOnly={!contextEnabled || !catalog || contextDisabled}
                      onAdd={(kind) => {
                        if (kind === "file") pickFiles();
                        else if (contextEnabled && !contextDisabled) setContextKind(kind);
                      }}
                    />
                    <ComposerToolbarLayout
                      add={
                        <>
                          {fileInput}
                          <ComposerAddMenu
                            onPickFiles={pickFiles}
                            onPickContext={
                              contextEnabled && !contextDisabled ? setContextKind : undefined
                            }
                          />
                          {contextEnabled && contextKind && (
                            <ContextPicker
                              kind={contextKind}
                              catalog={contextResources}
                              selected={contextIds}
                              disabled={contextDisabled}
                              onChange={setContexts}
                              onClose={() => setContextKind(null)}
                            />
                          )}
                        </>
                      }
                      permission={
                        <PermissionPicker
                          value={
                            target.sessionId ? session?.permissionMode || "ask" : permissionMode
                          }
                          disabled={
                            !online ||
                            !!pending ||
                            (!!target.sessionId && (!session || !!session.archivedAt))
                          }
                          running={busy}
                          onChange={(mode) =>
                            target.sessionId
                              ? configure("set_session_permission", { mode })
                              : setPermissionMode(mode)
                          }
                        />
                      }
                      settings={
                        session?.mode === "team" ? null : (
                          <>
                            <Select
                              label="选择 Agent"
                              value={target.sessionId ? session?.agentId || "" : agentId}
                              disabled={!online || !!pending || busy}
                              placeholder={
                                sourceSnapshot?.agents.length ? "选择 Agent" : "无可用 Agent"
                              }
                              options={(sourceSnapshot?.agents || []).map((agent) => ({
                                value: agent.id,
                                label: agent.name,
                              }))}
                              onValueChange={(value) => {
                                if (target.sessionId)
                                  configure("set_session_agent", { agentId: value, profileId: "" });
                                else {
                                  setAgentId(value);
                                  setModel({ profileId: "" });
                                }
                              }}
                            />
                            <ComputerModelPicker
                              variant="compact"
                              deviceId={deviceId}
                              sessionId={target.sessionId || undefined}
                              agentId={target.sessionId ? session?.agentId || "" : agentId}
                              providerInstanceId={session?.providerInstanceId}
                              workspaceId={target.sessionId ? session?.workspaceId : workspaceId}
                              nativeModel={
                                target.sessionId ? session?.nativeModel : model.nativeModel
                              }
                              profileId={target.sessionId ? session?.profileId : model.profileId}
                              reasoningEffort={
                                target.sessionId ? session?.reasoningEffort : model.reasoningEffort
                              }
                              allowReasoning={canConfigureReasoning}
                              disabled={!online || !!pending || !!session?.archivedAt}
                              onChange={(model) =>
                                target.sessionId
                                  ? configure("set_session_agent", {
                                      agentId: session?.agentId,
                                      providerInstanceId: session?.providerInstanceId,
                                      ...model,
                                      reasoningEffort: canConfigureReasoning
                                        ? model.reasoningEffort || ""
                                        : undefined,
                                    })
                                  : setModel(model)
                              }
                            />
                          </>
                        )
                      }
                    >
                      <VoiceButton
                        composerId={dictation.id}
                        disabled={
                          !canDictate || !!pending || sending || importing || !!draft.pending
                        }
                      />
                      <ComposerSendButton
                        busy={showStop}
                        title={showStop ? stopLabel : sendTitle}
                        aria-label={showStop ? stopLabel : busy ? "追加到队列" : "发送任务"}
                        disabled={showStop ? !online || !!pending || !!draft.stop : !canSend}
                        loading={showStop ? pending === "stop" : sending}
                        onClick={showStop ? stop : send}
                      />
                    </ComposerToolbarLayout>
                  </ComposerSurface>
                </ConversationComposerFrame>
              </ConversationComposerArea>
            </div>
          </div>
          {knownComputer && queueEdit && (
            <Modal title="编辑队列任务" onClose={() => setQueueEdit(undefined)}>
              <Textarea
                aria-label="队列任务内容"
                value={queueEdit.text}
                onChange={(event) => setQueueEdit({ ...queueEdit, text: event.target.value })}
              />
              <div className="modal-actions">
                <Button className="secondary" onClick={() => setQueueEdit(undefined)}>
                  取消
                </Button>
                <Button
                  className="primary"
                  disabled={!online || !!pending || !queueEdit.text.trim()}
                  onClick={() =>
                    void perform("queue-edit", async () => {
                      await computerRequest(deviceId, "manage_queue", {
                        sessionId: target.sessionId,
                        messageId: queueEdit.id,
                        revision: queueEdit.revision,
                        text: queueEdit.text,
                        action: "edit",
                      });
                      setQueueEdit(undefined);
                      await update();
                    })
                  }
                >
                  保存修改
                </Button>
              </div>
            </Modal>
          )}
        </section>
      </ConversationSourceScope.Provider>
    </ConversationSessionScope.Provider>
  );
}

import { QuestionAnswerFields, composeQuestionAnswer } from "./QuestionAnswerFields";
function QuestionAnswerFieldsRemote({
  deviceId,
  sessionId,
  team,
  disabled,
  onDone,
}: {
  deviceId: string;
  sessionId: string;
  team: NonNullable<MobileSession["teamRun"]>;
  disabled: boolean;
  onDone: () => Promise<unknown>;
}) {
  const connection = useComputerConnection(deviceId);
  const request = team.interaction!;
  const [choice, setChoice] = useState("");
  const [details, setDetails] = useState("");
  const [roleId, setRoleId] = useState("");
  const [agentId, setAgentId] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const answer = composeQuestionAnswer(choice, details);
  const roleRequest = request.kind === "add_role" || request.kind === "create_role";
  const valid =
    request.kind === "add_role" ? !!roleId : request.kind === "create_role" ? !!agentId : !!answer;
  const respond = async (approve: boolean) => {
    if (sending) return;
    setSending(true);
    setError("");
    try {
      await computerRequest(deviceId, "manage_team", {
        sessionId,
        teamId: team.id,
        interactionId: request.id,
        action: "respond",
        answer,
        approve,
        roleId,
        agentId,
      });
      await onDone();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setSending(false);
    }
  };
  return (
    <>
      {request.kind === "add_role" && (
        <Select
          label="执行电脑的角色"
          value={roleId}
          disabled={disabled || sending}
          onValueChange={setRoleId}
          options={(connection?.snapshot.roles || [])
            .filter((role) => request.roleIds.includes(role.id))
            .map((role) => ({ value: role.id, label: role.name }))}
        />
      )}
      {request.kind === "create_role" && (
        <>
          <p>
            {request.draft?.name} · {request.draft?.identity}
          </p>
          <Select
            label="新角色的执行器"
            value={agentId}
            disabled={disabled || sending}
            onValueChange={setAgentId}
            options={(connection?.snapshot.agents || []).map((agent) => ({
              value: agent.id,
              label: agent.name,
            }))}
          />
        </>
      )}
      <QuestionAnswerFields
        options={request.options.map((label) => ({ label }))}
        choice={choice}
        details={details}
        onChoice={setChoice}
        onDetails={setDetails}
        disabled={disabled || sending}
      />
      {error && <MessageFeedback>{error}</MessageFeedback>}
      <div className="computer-remote-actions">
        {roleRequest && (
          <Button
            className="secondary"
            disabled={disabled || sending}
            onClick={() => void respond(false)}
          >
            拒绝请求
          </Button>
        )}
        <Button
          className="primary"
          disabled={disabled || sending || !valid}
          loading={sending}
          onClick={() => void respond(true)}
        >
          {roleRequest ? "批准请求" : "提交回答"}
        </Button>
      </div>
    </>
  );
}
