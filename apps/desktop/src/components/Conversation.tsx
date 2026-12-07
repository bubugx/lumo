import type { MentionCandidate } from "../lib/mention-suggestions";
import { composerReferenceSources } from "../lib/composer-references";
import { availableRoles } from "../lib/role-mode";
import { ComposerSurface, ComposerSendButton } from "./ComposerSurface";
import { listWorkflows, workflowEnabled, WORKFLOW_CHANGED, WORKFLOW_MENTION, type Workflow } from "../lib/workflows";
import { ComposerAttachments, useComposerAttachments } from "./ComposerAttachments";
import { ConversationComposerToolbar } from "./ConversationComposerToolbar";
import { DevicePicker, useConversationDevices } from "./DevicePicker";
import { historyWindowStart } from "../lib/history-window";
import { rememberAgentSelection } from "../lib/agent-selection";
import { useMessageFocus } from "../lib/message-focus";
import { DesignReferences } from "./DesignReferences";
import { lazyView } from "./lazy-view";
import { Button as UiButton } from "@lumo/ui";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowDown,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from "react";
import { useShallow } from "zustand/react/shallow";
import { call, desktop, errorText, uid } from "../lib/bridge";
import { builtinCommands, type AgentCommand } from "../lib/commands";
import { patchSession, setSessionMode, setSessionPermission, useHub } from "../lib/store";
import type { Attachment, Role, Session } from "../lib/types";
import { useConversationScroll } from "../lib/use-conversation-scroll";
import { useComposerDraft } from "../lib/composer-draft";
import { ChangesSummary } from "./ActivityFloat";
import { Companion } from "./Companion";
import {
  ComposerContexts,
  RoleDirectory,
  type ContextKind,
} from "./ComposerControls";
import { ExecutionForm } from "./ExecutionBar";
import { MessageView } from "./Message";
import { MessageSelection } from "./MessageSelection";
import { TextReferences } from "./TextReferences";
import type { DraftReference, TextReference } from "../lib/text-references";
import { ProjectGitBranch } from "./ProjectGitBranch";
import { ProjectOpenMenu } from "./ProjectOpenMenu";
import { QuickStarts } from "./QuickStarts";
import {
  RichEditor,
  type RichEditorHandle,
} from "./RichEditor";
import { Select } from "./Select";
import { WorkflowQuestion } from "./WorkflowQuestion";
import { TaskTray } from "./TaskTray";
import { TeamInteraction } from "./TeamInteraction";
import { TeamPreparation, TeamProgress } from "./TeamProgress";
const RoleForm = lazyView(() =>
  import("./Management").then((m) => ({ default: m.RoleForm })),
);
export const Conversation = memo(function Conversation() {
  const s = useHub(
    useShallow((state) => ({
      activeSession: state.activeSession,
      activeWorkspace: state.activeWorkspace,
      addWorkspace: state.addWorkspace,
      agents: state.agents,
      defaultPermissionMode: state.defaultPermissionMode,
      detections: state.detections,
      libraryRoot: state.libraryRoot,
      newSession: state.newSession,
      notify: state.notify,
      page: state.page,
      plugins: state.plugins,
      profiles: state.profiles,
      reportedCommands: state.reportedCommands,
      resources: state.resources,
      roles: state.roles,
      scan: state.scan,
      stop: state.stop,
      update: state.update,
      workspaces: state.workspaces,
    })),
  );
  const session = useHub((state) =>
    state.sessions.find((t) => t.id === state.activeSession),
  );
  const workflowQuestion = useHub(state => session ? state.workflowQuestions[session.id] : undefined);
  const computers = useConversationDevices(session);
  const workflowsEnabled = desktop && workflowEnabled(s);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  useEffect(() => {
    if (!workflowsEnabled) return;
    let sequence = 0;
    const refresh = () => {
      const request = ++sequence;
      void listWorkflows(call).then(items => {
        if (sequence === request) setWorkflows(items);
      }).catch(() => {
        if (sequence === request) setWorkflows([]);
      });
    };
    refresh();
    window.addEventListener(WORKFLOW_CHANGED, refresh);
    return () => {
      sequence++;
      window.removeEventListener(WORKFLOW_CHANGED, refresh);
    };
  }, [workflowsEnabled]);
  const busy = !!session && ["thinking", "approval"].includes(session.status);
  const canSteer =
    session?.mode === "team" && session.teamRun?.status === "active";
  const { draft: { text, mentionIds }, updateDraft } = useComposerDraft(s.activeWorkspace, session?.id);
  const setText = useCallback((value: SetStateAction<string>) => {
    updateDraft(draft => ({ ...draft, text: typeof value === "function" ? value(draft.text) : value }));
  }, [updateDraft]);
  const setMentionIds = useCallback((value: SetStateAction<string[]>) => {
    updateDraft(draft => ({ ...draft, mentionIds: typeof value === "function" ? value(draft.mentionIds) : value }));
  }, [updateDraft]);
  const [editing, setEditing] = useState<Role | null>(null);
  const sendingDrafts = useRef(new Set<string>());
  const [pendingDesignReferences, setPendingDesignReferences] = useState<
    string[]
  >([]);
  const conversationRef = useRef<HTMLElement>(null);
  const lastNativeDrop = useRef("");
  const designPaintStarts = useRef(new Map<string, number>());
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      for (const id of pendingDesignReferences) {
        const start = designPaintStarts.current.get(id);
        if (start !== undefined) {
          performance.measure("lumo.design-reference.chip-paint", {
            start,
            detail: { id },
          });
          designPaintStarts.current.delete(id);
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingDesignReferences]);
  useEffect(() => {
    setPendingDesignReferences([]);
  }, [session?.id]);
  const [commands, setCommands] = useState<AgentCommand[]>([]);
  const [executionForm, setExecutionForm] = useState<"goal" | "loop" | null>(
    null,
  );
  const [contextKind, setContextKind] = useState<ContextKind | null>(null);
  const [fileDrop, setFileDrop] = useState(false);
  const editorRef = useRef<RichEditorHandle>(null);
  const { attachments, setAttachments, importing: importingAttachments, addAttachments, pickFiles } =
    useComposerAttachments(session?.id, editorRef, s.notify);
  const [importingMentions, setImportingMentions] = useState(false);
  const importing = importingAttachments || importingMentions;
  const composerRef = useRef<HTMLDivElement>(null);
  const [referenceDrafts, setReferenceDrafts] = useState<Record<string, DraftReference[]>>({});
  const referenceSession = session?.id || "";
  const references = referenceDrafts[referenceSession] || [];
  const hasAttachments = attachments.length > 0 || references.some(reference => reference.attachment);
  const addReference = useCallback((reference: DraftReference) => {
    setReferenceDrafts(drafts => ({
      ...drafts,
      [reference.sessionId]: [...(drafts[reference.sessionId] || []), reference],
    }));
    requestAnimationFrame(() => editorRef.current?.focus());
  }, []);
  const removeReferences = (sessionId: string, ids: string[]) => {
    setReferenceDrafts(drafts => {
      if (!drafts[sessionId]) return drafts;
      const next = { ...drafts };
      const remaining = next[sessionId].filter(reference => !ids.includes(reference.id));
      if (remaining.length) next[sessionId] = remaining;
      else delete next[sessionId];
      return next;
    });
  };
  useEffect(() => {
    setEditing(null);
    setExecutionForm(null);
    setContextKind(null);
  }, [s.page, session?.id]);
  const attachmentsHandler = useRef(addAttachments);
  attachmentsHandler.current = addAttachments;
  useEffect(() => {
    const select = (event: Event) => {
      const data = (event as CustomEvent<import("./Browser").BrowserReference>)
        .detail;
      const content = `网页节点引用${data.annotation ? `\n标注：${data.annotation}` : ""}\n页面：${data.title}\nURL：${data.url}\n选择器：${data.selector}\n\n文本：\n${data.text}\n\nHTML：\n${data.html}`;
      attachmentsHandler.current([
        new File([content], `网页节点-${data.tag}.txt`, { type: "text/plain" }),
      ]);
      editorRef.current?.focus();
    };
    window.addEventListener("lumo:browser-reference", select);
    return () => window.removeEventListener("lumo:browser-reference", select);
  }, []);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false,
      unlisten: (() => void) | undefined;
    const handleNativeDrop = (e: Parameters<Parameters<ReturnType<typeof getCurrentWindow>["onDragDropEvent"]>[0]>[0]) => {
        if (e.payload.type === "leave") { setFileDrop(false); return; }
        // Wry reports macOS points and other platforms physical pixels. The
        // event can be delivered by either the window target or its main
        // WebView, so use the whole conversation surface as the drop zone.
        const r = conversationRef.current?.getBoundingClientRect();
        const p = e.payload.position;
        const d = /Mac/i.test(navigator.platform) ? 1 : window.devicePixelRatio;
        const inside = !!(
          r &&
          p.x / d >= r.left &&
          p.x / d <= r.right &&
          p.y / d >= r.top &&
          p.y / d <= r.bottom
        );
        setFileDrop(e.payload.type !== "drop" && inside);
        if (e.payload.type === "drop" && inside && e.payload.paths.length) {
          const signature = e.payload.paths.join("\u001f");
          if (lastNativeDrop.current === signature) return;
          lastNativeDrop.current = signature;
          window.setTimeout(() => {
            if (lastNativeDrop.current === signature) lastNativeDrop.current = "";
          }, 400);
          attachmentsHandler.current(e.payload.paths);
          editorRef.current?.focus();
        }
      };
    void Promise.all([
      getCurrentWindow().onDragDropEvent(handleNativeDrop),
      getCurrentWebview().onDragDropEvent(handleNativeDrop),
    ]).then((fns) => {
      const cleanup = () => fns.forEach((fn) => fn());
      if (disposed) cleanup();
      else unlisten = cleanup;
    }).catch(e => useHub.getState().notify(`无法监听文件拖入：${errorText(e)}`));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  const pickFilesRef = useRef(pickFiles);
  pickFilesRef.current = pickFiles;
  useEffect(() => {
    const add = () => void pickFilesRef.current();
    window.addEventListener("lumo:add-source", add);
    return () => window.removeEventListener("lumo:add-source", add);
  }, []);
  const { scroll, content, atBottom, bottom } = useConversationScroll(session?.id);
  const installed = s.agents.filter((a) =>
    s.detections.some((d) => d.id === a.id && d.installed),
  );
  const agent =
    installed.find((a) => a.id === session?.agentId) || installed[0];
  const project = s.workspaces.find(
    (w) => w.id === (session?.workspaceId || s.activeWorkspace),
  );
  useEffect(() => {
    let disposed = false;
    const base = builtinCommands(agent?.protocol);
    setCommands(base);
    if (desktop && project)
      void call<AgentCommand[]>("agent_commands", {
        cwd: project.path,
        protocol: agent?.protocol || "",
      })
        .then((items) => {
          if (!disposed)
            setCommands([
              ...base,
              ...items.filter(
                (item) => !base.some((b) => b.name === item.name),
              ),
            ]);
        })
        .catch((e) => s.notify(errorText(e)));
    return () => {
      disposed = true;
    };
  }, [agent?.id, project?.id]);
  useEffect(() => {
    const compose = (e: Event) => {
      const draft = (
        e as CustomEvent<string | import("../lib/plugin-composer").PluginDraft>
      ).detail;
      if (typeof draft === "string") {
        setText(draft);
        return;
      }
      if (!draft || draft.sessionId !== useHub.getState().activeSession) return;
      if (draft.mode === "replace" || draft.text) {
        setText((previous) =>
          draft.mode === "append" && previous.trim()
            ? `${previous}\n\n${draft.text}`
            : draft.text,
        );
      }
      setAttachments((previous) => [...previous, ...draft.attachments]);
      draft.textReferences?.forEach(addReference);
      if (draft.pendingReferenceId && draft.referenceStartedAt !== undefined)
        designPaintStarts.current.set(
          draft.pendingReferenceId,
          draft.referenceStartedAt,
        );
      if (draft.pendingReferenceId)
        setPendingDesignReferences((ids) => [
          ...new Set([...ids, draft.pendingReferenceId!]),
        ]);
      if (draft.mentionIds?.length)
        setMentionIds((previous) => [
          ...new Set([...previous, ...draft.mentionIds!]),
        ]);
      requestAnimationFrame(() => editorRef.current?.focus());
    };
    const ready = (e: Event) => {
      const detail = (
        e as CustomEvent<{ sessionId: string; id: string; error?: string }>
      ).detail;
      if (detail.sessionId !== useHub.getState().activeSession) return;
      setPendingDesignReferences((ids) => ids.filter((id) => id !== detail.id));
      if (detail.error) {
        setMentionIds((ids) =>
          ids.filter((id) => id !== `design:${detail.id}`),
        );
        useHub.getState().notify("设计引用关联失败，请重新选择节点");
      }
    };
    window.addEventListener("lumo:design-reference-ready", ready);
    window.addEventListener("lumo:compose", compose);
    return () => {
      window.removeEventListener("lumo:compose", compose);
      window.removeEventListener("lumo:design-reference-ready", ready);
    };
  }, [addReference, setText, setMentionIds, setAttachments]);
  const patch = (data: Partial<NonNullable<typeof session>>) => {
    if (
      busy &&
      Object.keys(data).some(
        (key) =>
          ![
            "agentId",
            "providerInstanceId",
            "profileId",
            "nativeModel",
            "reasoningEffort",
            "nativeIds",
          ].includes(key),
      )
    )
      return;
    let t = session;
    if (!t) {
      const projectId = s.activeWorkspace;
      t = s.newSession(data.mode || "single") || undefined;
      if (t) {
        patchSession(t.id, (x) => ({ ...x, workspaceId: projectId }));
        s.update({ activeWorkspace: projectId });
        t = useHub.getState().sessions.find((x) => x.id === t!.id);
      }
    }
    if (t) patchSession(t.id, (x) => {
      const next = { ...x, ...data };
      if (["agentId", "providerInstanceId", "profileId", "nativeModel", "reasoningEffort"].some(key => key in data)) rememberAgentSelection(next);
      return next;
    });
  };
  const submit = async (override?: string) => {
    const draftOwner = session?.id || s.activeWorkspace;
    if (sendingDrafts.current.has(draftOwner)) return;
    const input = override ?? text;
    if (
      (!input.trim() && !hasAttachments) ||
      importing ||
      pendingDesignReferences.length
    )
      return;
    const command = input.trim().split(/\s/)[0];
    if (/^\/(goal|loop)$/.test(input.trim())) {
      setExecutionForm(command === "/goal" ? "goal" : "loop");
      return;
    }
    if (command === "/new") {
      setText("");
      setMentionIds([]);
      s.newSession(session?.mode);
      return;
    }
    if (command === "/status") {
      s.notify(
        `${agent?.name || "未选择 Agent"} · ${session?.profileId ? s.profiles.find((p) => p.id === session.profileId)?.name : "原生模型"} · ${session?.status || "idle"}`,
      );
      setText("");
      return;
    }
    if (!agent) {
      s.notify("未检测到可用 Agent，请到设置中配置 CLI");
      return;
    }
    if (!session) {
      const projectId = s.activeWorkspace;
      const t = s.newSession();
      if (t) {
        patchSession(t.id, (x) => ({
          ...x,
          agentId: agent.id,
          workspaceId: projectId,
        }));
        s.update({ activeWorkspace: projectId });
      }
    }
    if (session && session.agentId !== agent.id)
      patchSession(session.id, (t) => ({
        ...t,
        agentId: agent.id,
        profileId: "",
      }));
    let loaded = [...attachments, ...references.flatMap(reference => reference.attachment ? [reference.attachment] : [])];
    const fileIds = mentionIds.filter((id) => id.startsWith("file:"));
    if (fileIds.length) {
      setImportingMentions(true);
      try {
        loaded = [
          ...loaded,
          ...(await Promise.all(
            fileIds.map((id) =>
              call<Attachment>("import_attachment_path", {
                path: id.slice(5),
                sessionId: session?.id,
              }),
            ),
          )),
        ];
      } catch (e) {
        s.notify(errorText(e));
        return;
      } finally {
        setImportingMentions(false);
      }
    }
    if (loaded.length > 12 || loaded.reduce((total, file) => total + file.size, 0) > 50 * 1024 * 1024) {
      s.notify("每次最多 12 个附件，总大小不能超过 50 MB");
      return;
    }
    const value = input;
    const sentMentions = mentionIds;
    const sentAttachments = attachments;
    const sentSessionId = useHub.getState().activeSession;
    const sentReferenceIds = references.map(reference => reference.id);
    removeReferences(referenceSession, sentReferenceIds);
    const submitted = { text, mentionIds };
    // Keep the persisted text until admission returns. A reload while the
    // host is accepting the request must leave the draft recoverable.
    setAttachments([]);
    sendingDrafts.current.add(draftOwner);
    void useHub.getState().send(value, loaded, {
      mentionIds: sentMentions.filter(id => !id.startsWith("file:")),
      commands,
      sessionId: session?.id,
      textReferences: references,
    }).then(() => {
      updateDraft(draft => draft.text === submitted.text && draft.mentionIds === submitted.mentionIds
        ? { text: "", mentionIds: [] }
        : draft);
    }).catch(e => {
      if (useHub.getState().activeSession === sentSessionId) {
        setText(previous => previous || value);
        setAttachments(previous => previous.length ? previous : sentAttachments);
        setMentionIds(previous => previous.length ? previous : sentMentions);
      }
      references.forEach(reference => {
        setReferenceDrafts(drafts => ({
          ...drafts,
          [reference.sessionId]: [...(drafts[reference.sessionId] || []), reference],
        }));
      });
      s.notify(errorText(e));
    }).finally(() => {
      sendingDrafts.current.delete(draftOwner);
    });
  };
  return (
    <section
      className={`conversation ${!session?.messages.length ? "is-empty" : ""}`}
      ref={conversationRef}
      onDragOverCapture={event => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setFileDrop(true);
        }
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFileDrop(false);
      }}
      onDropCapture={event => {
        const files = [...event.dataTransfer.files];
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        setFileDrop(false);
        attachmentsHandler.current(files);
        editorRef.current?.focus();
      }}
    >
      {session?.deviceTask?.origin && <div className="device-source-banner">来自 {session.deviceTask.origin.deviceName} · {session.deviceTask.origin.sessionName} 的协作任务，结果会回传到来源会话。</div>}
      <div className="conversation-scroll" ref={scroll}>
        <div className="conversation-content" ref={content}>
          {session?.messages.length ? (
            <MessageHistory key={session.id} session={session} onReference={addReference} />
          ) : (
            <div className="welcome">
              <div className="welcome-mascot">
                <Companion interactive />
              </div>
              <h1>
                {session?.mode === "team" ? "让角色协作完成任务" : "想做些什么？"}
              </h1>
              <QuickStarts
                onChoose={(prompt) => {
                  setText((draft) =>
                    draft.trim() ? `${draft}\n\n${prompt}` : prompt,
                  );
                  requestAnimationFrame(() => editorRef.current?.focus());
                }}
              />
            </div>
          )}
        </div>
      </div>
      <div className="composer-area">
        {!!session?.messages.length && !atBottom && (
          <UiButton
            className={`conversation-bottom ${busy ? "working" : ""}`}
            title="滚动到最新消息"
            aria-label="滚动到最新消息"
            onClick={bottom}
          >
            {busy && (
              <span className="scroll-working" aria-label="正在执行">
                <i />
                <i />
                <i />
              </span>
            )}
            <ArrowDown size={17} className="scroll-arrow" />
          </UiButton>
        )}
        <div className={`composer-wrap${fileDrop ? " is-file-drop" : ""}`} ref={composerRef}>
          {fileDrop && <div className="composer-drop-hint">松开即可添加到当前会话</div>}
          {busy && !workflowQuestion && !session?.messages.some(m => m.role === "assistant" && !m.segmentClosed && ["thinking", "approval"].includes(m.status || "")) && (
            <p className="execution-current" role="status">正在准备执行上下文并连接 Agent…</p>
          )}
          <ChangesSummary sessionId={session?.id} />
          <TaskTray session={session} />
          <TeamProgress session={session} />
          <TeamInteraction session={session} />
          {session && workflowQuestion ? <WorkflowQuestion key={workflowQuestion.id} sessionId={session.id} question={workflowQuestion}/> : <>
          <div className="context-bar">
            <Select
              className="conversation-mode"
              label="会话模式"
              value={session?.mode || "single"}
              disabled={busy}
              options={[
                { value: "single", label: "对话模式" },
                { value: "team", label: "角色模式" },
              ]}
              onValueChange={(value) => {
                const mode = value === "team" ? "team" : "single";
                if (!session) {
                  patch({ mode });
                  return;
                }
                try {
                  setSessionMode(session.id, mode);
                } catch (error) {
                  s.notify(errorText(error));
                }
              }}
            />

            {project ? (
              <ProjectOpenMenu
                project={project}
                onChange={() =>
                  void s.addWorkspace(
                    project.filePath ? "file" : "directory",
                    true,
                  )
                }
                disabled={busy}
              />
            ) : (
              <UiButton
                className="project-button"
                disabled={busy}
                onClick={() => void s.addWorkspace("file", true)}
              >
                选择文件
              </UiButton>
            )}
            {project && <ProjectGitBranch key={JSON.stringify([project.id, project.path, session?.id])}
              projectId={project.id} sessionId={session?.id} busy={busy} />}
            {project && (
              <UiButton
                className="icon-button"
                disabled={busy}
                title="移除项目关联"
                onClick={() => {
                  patch({
                    workspaceId: "",
                    directory: undefined,
                    nativeIds: {},
                  });
                  s.update({ activeWorkspace: "" });
                  void s.scan();
                }}
              >
                <X size={13} />
              </UiButton>
            )}
          </div>
          <ComposerSurface>
            <TextReferences
              key={referenceSession}
              references={references}
              onRemove={ids => removeReferences(referenceSession, ids)}
            />
            <ComposerContexts
              ids={session?.contextIds || []}
              resources={s.resources}
              onRemove={(id) => patch({
                contextIds: session?.contextIds?.filter((item) => item !== id),
                nativeIds: {},
              })}
            />
            <ComposerAttachments
              attachments={attachments}
              importing={importing}
              onRemove={(id) => setAttachments((current) => current.filter((item) => item.id !== id))}
            />
            {session && (
              <DesignReferences
                sessionId={session.id}
                mentions={mentionIds}
                pending={pendingDesignReferences}
                onRemove={(id) =>
                  setMentionIds((ids) => ids.filter((value) => value !== id))
                }
              />
            )}
            <RichEditor
              key={session?.id || "new"}
              ref={editorRef}
              value={text}
              onChange={(v, ids) => {
                updateDraft(previous => ({
                  text: v,
                  mentionIds: [...new Set([
                    ...previous.mentionIds.filter(id => id.startsWith("design:")),
                    ...ids.filter(id => !id.startsWith("design:")),
                  ])],
                }));
              }}
              resources={[...(workflowsEnabled ? workflows.map(workflow => ({
                id: WORKFLOW_MENTION + workflow.id, name: workflow.name, kind: "workflow",
                description: workflow.description || "按已配置的步骤执行",
              })) : []), { id: "team:auto", name: "team", kind: "team", description: "启动团队协作，自动分配已有角色" }, ...computers.filter(t => !session?.deviceTask && t.online && t.supported).map(t => ({ id: "device:" + t.deviceId, name: t.deviceName, kind: "device", description: "派发到电脑 · " + (t.state?.snapshot.workspaces.find(w => w.id === t.workspaceId)?.name || "请先配置执行项目") })), ...s.resources
                .filter(
                  (r) =>
                    (r.kind === "skill" || r.kind === "rule" || r.kind === "knowledge") &&
                    ((project && r.path.startsWith(project.path + "/")) ||
                      (s.libraryRoot &&
                        r.path.startsWith(s.libraryRoot + "/"))),
                )
                .map((r) => ({
                  id: "resource:" + r.id,
                  name: r.name,
                  kind: r.kind,
                  description: r.kind === "skill" ? "引用技能" : "引用任务规则",
                }))]}
              mentionSources={[
                ...composerReferenceSources(s.plugins),
                ...(project && desktop ? [{
                  id: "workspace-files",
                  label: "项目文件与目录",
                  search: (query: string, offset: number, limit: number) => call<MentionCandidate[]>("search_project_files", {
                    cwd: project.path, query, offset, limit,
                  }),
                }] : []),
              ]}
              onAdd={(kind) =>
                kind === "file" ? void pickFiles() : setContextKind(kind)
              }
              commands={[
                ...commands,
                ...(s.reportedCommands[agent?.id || ""] || []).filter(
                  (c) => !commands.some((x) => x.name === c.name),
                ),
              ]}
              members={availableRoles(s.roles, s.detections)}
              onSubmit={submit}
              onFiles={addAttachments}
              placeholder={
                session?.mode === "team"
                  ? canSteer
                    ? "补充要求，团队会自动调整下一步…"
                    : "描述任务，Agent 会自动分工协作…"
                  : "随心输入，开始一个任务…"
              }
            />
            <ConversationComposerToolbar
              session={session}
              agent={agent}
              installed={installed}
              permission={session?.permissionMode || s.defaultPermissionMode || "auto"}
              onPermissionChange={(mode) => {
                void setSessionPermission(session?.id || "", mode).catch((e) => s.notify(errorText(e)));
              }}
              onPickFiles={() => void pickFiles()}
              contextKind={contextKind}
              onContextKindChange={setContextKind}
              patch={patch}
              onLeaveAgent={() => { if (session) rememberAgentSelection(session); }}
              device={session && <DevicePicker session={session} patch={patch} disabled={busy} />}
              team={session?.mode === "team" ? (
                <RoleDirectory
                  session={session}
                  disabled={busy}
                  onEdit={(r) => setEditing(r || {
                    id: uid(),
                    name: "",
                    agentId: agent?.id || "",
                    profileId: "",
                    identity: "",
                    color: "#7b7b7b",
                  })}
                />
              ) : undefined}
            >
              <ComposerSendButton
                busy={busy}
                title={busy ? "停止任务" : "发送任务"}
                aria-label={busy ? "停止任务" : "发送任务"}
                disabled={
                  !busy &&
                  ((!text.trim() && !hasAttachments) ||
                    importing ||
                    pendingDesignReferences.length > 0)
                }
                onClick={() => (busy ? void s.stop() : void submit())}
              />
            </ConversationComposerToolbar>
          </ComposerSurface>
          </>}
        </div>
        {!desktop && (
          <span className="preview-note">
            浏览器预览 · 本机功能请在桌面应用中使用
          </span>
        )}
      </div>
      {executionForm && (
        <ExecutionForm
          kind={executionForm}
          onClose={() => setExecutionForm(null)}
          onStart={(command) => {
            setExecutionForm(null);
            void submit(command);
          }}
        />
      )}
      {editing && <RoleForm role={editing} onClose={() => setEditing(null)} />}
    </section>
  );
});

// Scroll-position UI and composer keystrokes must not reconcile every message.
const MessageHistory = memo(function MessageHistory({
  session,
  onReference,
}: {
  session: Session;
  onReference: (reference: TextReference) => void;
}) {
  const [start, setStart] = useState(() =>
    historyWindowStart(session.messages),
  );
  const focus = useMessageFocus((state) =>
    state.sessionId === session.id ? state.messageId : "",
  );
  const target = focus
    ? session.messages.findIndex((message) => message.id === focus)
    : -1;
  const first = Math.min(
    start,
    Math.max(0, session.messages.length - 2),
    target < 0 ? Infinity : target,
  );
  const anchor = useRef<{
    node: HTMLElement;
    height: number;
    top: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (first < start) setStart(first);
    const previous = anchor.current;
    if (previous) {
      previous.node.scrollTop =
        previous.top + previous.node.scrollHeight - previous.height;
      anchor.current = null;
    }
  }, [first]);
  const earlierRef = useRef<HTMLDivElement>(null);
  const messageList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sentinel = earlierRef.current;
    const node = sentinel?.closest<HTMLElement>(".conversation-scroll");
    if (!sentinel || !node || first <= 0) return;
    let scheduled = false;
    const prepare = () => {
      if (scheduled) return;
      scheduled = true;
      anchor.current = { node, height: node.scrollHeight, top: node.scrollTop };
      setStart(historyWindowStart(session.messages, first, { messages: 12, characters: 256 * 1024 }));
    };
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) prepare();
    }, { root: node, rootMargin: `${Math.max(2400, node.clientHeight * 4)}px 0px 0px 0px` });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [first, session.id, session.messages.length]);
  return (
    <div className="messages" ref={messageList}>
      <MessageSelection host={messageList} sessionId={session.id} onReference={onReference} />
      {first > 0 && <div ref={earlierRef} className="history-load-sentinel" aria-hidden="true" />}
      {session.messages.slice(first).map((message) => (
        <MessageView
          key={message.id}
          message={message}
          sessionId={session.id}
        />
      ))}
      <TeamPreparation session={session} />
    </div>
  );
});
