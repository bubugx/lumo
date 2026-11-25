import { availableRoles } from "../lib/role-mode";
import { ComposerSurface, ComposerSendButton } from "./ComposerSurface";
import { DevicePicker, useConversationDevices } from "./DevicePicker";
import { historyWindowStart } from "../lib/history-window";
import { agentSelection, rememberAgentSelection } from "../lib/agent-selection";
import { useMessageFocus } from "../lib/message-focus";
import { DesignReferences } from "./DesignReferences";
import { lazyView } from "./lazy-view";
import { sessionModeLocked } from "@lumo/protocol";
import { Button as UiButton } from "@lumo/ui";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown,
  FileText,
  Loader2,
  Plus,
  X,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { call, desktop, errorText, uid } from "../lib/bridge";
import { builtinCommands, type AgentCommand } from "../lib/commands";
import { patchSession, setSessionPermission, useHub } from "../lib/store";
import type { Attachment, Role, Session } from "../lib/types";
import { useConversationScroll } from "../lib/use-conversation-scroll";
import { ChangesSummary } from "./ActivityFloat";
import { Companion } from "./Companion";
import {
  ContextPicker,
  RoleDirectory,
  PermissionPicker,
  type ContextKind,
} from "./ComposerControls";
import { ExecutionForm } from "./ExecutionBar";
import { MessageView } from "./Message";
import { ModelPicker } from "./ModelPicker";
import { ProjectGitInfo } from "./ProjectGitInfo";
import { ProjectOpenMenu } from "./ProjectOpenMenu";
import { ProviderInstancePicker } from "./ProviderAccounts";
import { QuickStarts } from "./QuickStarts";
import {
  RichEditor,
  type MentionCandidate,
  type RichEditorHandle,
} from "./RichEditor";
import { Menu, Select } from "./Select";
import { TaskTray } from "./TaskTray";
import { TeamInteraction } from "./TeamInteraction";
import { TeamPreparation, TeamProgress } from "./TeamProgress";
import { SessionDeliveries } from "./SessionDeliveries";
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
  const computers = useConversationDevices(session);
  const busy = !!session && ["thinking", "approval"].includes(session.status);
  const canSteer =
    session?.mode === "team" && session.teamRun?.status === "active";
  const [text, setText] = useState(""),
    [editing, setEditing] = useState<Role | null>(null);
  const [mentionIds, setMentionIds] = useState<string[]>([]);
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
    setMentionIds((ids) => ids.filter((id) => !id.startsWith("design:")));
    setPendingDesignReferences([]);
  }, [session?.id]);
  const [commands, setCommands] = useState<AgentCommand[]>([]);
  const [executionForm, setExecutionForm] = useState<"goal" | "loop" | null>(
    null,
  );
  const [contextKind, setContextKind] = useState<ContextKind | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [importing, setImporting] = useState(false);
  const [fileDrop, setFileDrop] = useState(false);
  const editorRef = useRef<RichEditorHandle>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const importQueue = useRef(Promise.resolve());
  const draftRef = useRef({ text, attachments });
  draftRef.current = { text, attachments };
  useEffect(() => {
    setEditing(null);
    setExecutionForm(null);
    setContextKind(null);
  }, [s.page, session?.id]);
  const currentSessionRef = useRef(session?.id);
  currentSessionRef.current = session?.id;
  const addAttachments = (inputs: (File | string)[]) => {
    const targetSession = session?.id;
    importQueue.current = importQueue.current.then(async () => {
      setImporting(true);
      try {
        const loaded: Attachment[] = [];
        const directories: string[] = [];
        for (const input of inputs) {
          if (typeof input === "string") {
            const entry = await call<{path:string; directory:boolean}>("inspect_attachment_path", {path:input});
            if (entry.directory) { directories.push("directory:" + entry.path); continue; }
            loaded.push(
              await call<Attachment>("import_attachment_path", {
                path: input,
                sessionId: session?.id,
              }),
            );
          } else {
            if (input.size > 20 * 1024 * 1024)
              throw new Error("单个附件不能超过 20 MB");
            const data = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve(String(reader.result).split(",")[1]);
              reader.onerror = () => reject(new Error("无法读取文件"));
              reader.readAsDataURL(input);
            });
            loaded.push(
              await call<Attachment>("import_attachment", {
                name: input.name,
                data,
                sessionId: session?.id,
              }),
            );
          }
        }
        if (currentSessionRef.current !== targetSession) {s.notify("已切换会话，请在目标会话重新添加文件");return;}
        for (const id of [...new Set(directories)]) editorRef.current?.insertMention(id, id.slice(10).split(/[\\/]/).pop() || id.slice(10));
        setAttachments((prev) => {
          const merged = [...prev, ...loaded];
          if (
            merged.length > 12 ||
            merged.reduce((n, a) => n + a.size, 0) > 50 * 1024 * 1024
          ) {
            s.notify("每次最多 12 个附件，总大小不能超过 50 MB");
            return prev;
          }
          return merged;
        });
      } catch (e) {
        s.notify(errorText(e));
      } finally {
        setImporting(false);
      }
    });
  };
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
  const pickFiles = async () => {
    try {
      const paths = await open({
        title: "添加文件或图片",
        multiple: true,
        directory: false,
      });
      if (paths) addAttachments(Array.isArray(paths) ? paths : [paths]);
    } catch (e) {
      s.notify(errorText(e));
    }
  };
  const pickFilesRef = useRef(pickFiles);
  pickFilesRef.current = pickFiles;
  useEffect(() => {
    const add = () => void pickFilesRef.current();
    window.addEventListener("lumo:add-source", add);
    return () => window.removeEventListener("lumo:add-source", add);
  }, []);
  const { scroll, atBottom, bottom } = useConversationScroll(
    session?.id,
    session?.messages,
  );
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
  const findFiles = async (query: string): Promise<MentionCandidate[]> => {
    const requirements = s.plugins.find(
      (p) =>
        p.id === "lumo.requirements" &&
        p.enabled &&
        p.manifest.permissions.includes("requirements.read"),
    );
    const [files, docs] = await Promise.all([
      project && desktop
        ? call<MentionCandidate[]>("search_project_files", {
            cwd: project.path,
            query,
          }).catch(() => [])
        : Promise.resolve([]),
      requirements && desktop
        ? call<{ items: { id: string; number: string; title: string }[] }>(
            "plugin_requirements",
            {
              pluginId: requirements.id,
              action: "list",
              args: { query, limit: 20 },
              sessionId: session?.id || "",
            },
          )
            .then((r) =>
              r.items.map((d) => ({
                id: "requirement:" + d.id,
                name: d.number + " " + d.title,
                kind: "requirement",
                description: "按需引用需求正文、讨论与执行活动",
              })),
            )
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    return [...docs, ...(files || [])];
  };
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
      setText((previous) =>
        draft.mode === "append" && previous.trim()
          ? `${previous}\n\n${draft.text}`
          : draft.text,
      );
      setAttachments((previous) => [...previous, ...draft.attachments]);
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
  }, []);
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
    const input = override ?? text;
    if (
      (!input.trim() && !attachments.length) ||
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
    let loaded = attachments;
    const fileIds = mentionIds.filter((id) => id.startsWith("file:"));
    if (fileIds.length) {
      setImporting(true);
      try {
        loaded = [
          ...attachments,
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
        setImporting(false);
      }
    }
    const value = input;
    setText("");
    setAttachments([]);
    setMentionIds([]);
    void useHub.getState().send(value, loaded, {
      mentionIds: mentionIds.filter((id) => !id.startsWith("file:")),
      commands,
    }).catch(e => s.notify(errorText(e)));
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
      <SessionDeliveries session={session} />
      <div className="conversation-scroll" ref={scroll}>
        {session?.messages.length ? (
          <MessageHistory key={session.id} session={session} />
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
          {busy && !session?.messages.some(m => m.role === "assistant" && !m.segmentClosed && ["thinking", "approval"].includes(m.status || "")) && (
            <p className="execution-current" role="status">正在准备执行上下文并连接 Agent…</p>
          )}
          <ChangesSummary sessionId={session?.id} />
          <TaskTray session={session} />
          <TeamProgress session={session} />
          <TeamInteraction session={session} />
          <div className="context-bar">
            <Select
              className="conversation-mode"
              label="会话模式"
              value={session?.mode || "single"}
              disabled={busy || sessionModeLocked(session)}
              options={[
                { value: "single", label: "Agent" },
                { value: "team", label: "角色模式" },
              ]}
              onValueChange={(v) => patch({ mode: v as "single" | "team" })}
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
            <ProjectGitInfo cwd={project?.path} />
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
            {!!session?.contextIds?.length && (
              <div className="composer-contexts">
                {session.contextIds.map((id) => {
                  const r = s.resources.find((r) => r.id === id);
                  return (
                    <span className="context-chip" key={id} title={r?.path}>
                      {r?.name || "资源已移除"}
                      <UiButton
                        title={`移除引用 ${r?.name || id}`}
                        onClick={() =>
                          patch({
                            contextIds: session.contextIds!.filter(
                              (x) => x !== id,
                            ),
                            nativeIds: {},
                          })
                        }
                      >
                        <X size={12} />
                      </UiButton>
                    </span>
                  );
                })}
              </div>
            )}
            {(attachments.length > 0 || importing) && (
              <div className="composer-attachments">
                {attachments.map((a) => (
                  <div
                    key={a.id}
                    className={`attachment-card ${a.preview ? "attachment-image" : ""}`}
                    title={a.name}
                  >
                    {a.preview ? (
                      <img src={a.preview} alt={a.name} />
                    ) : (
                      <FileText size={23} />
                    )}
                    {!a.preview && (
                      <span>
                        {a.name}
                        <small>
                          {a.mime.startsWith("image/")
                            ? "图片"
                            : `${Math.ceil(a.size / 1024)} KB`}
                        </small>
                      </span>
                    )}
                    <UiButton
                      className="icon-button"
                      aria-label={`移除附件 ${a.name}`}
                      title={`移除附件 ${a.name}`}
                      onClick={() =>
                        setAttachments((prev) =>
                          prev.filter((x) => x.id !== a.id),
                        )
                      }
                    >
                      <X size={12} />
                    </UiButton>
                  </div>
                ))}
                {importing && (
                  <span className="attachment-loading">
                    <Loader2 className="spin" size={15} />
                    正在添加…
                  </span>
                )}
              </div>
            )}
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
                setText(v);
                setMentionIds((previous) => [...new Set([
                  ...previous.filter((id) => id.startsWith("design:")),
                  ...ids.filter((id) => !id.startsWith("design:")),
                ])]);
              }}
              resources={[{ id: "team:auto", name: "team", kind: "team", description: "启动团队协作，自动分配已有角色" }, ...computers.filter(t => !session?.deviceTask && t.online && t.supported).map(t => ({ id: "device:" + t.deviceId, name: t.deviceName, kind: "device", description: "派发到电脑 · " + (t.state?.snapshot.workspaces.find(w => w.id === t.workspaceId)?.name || "请先配置执行项目") })), ...s.resources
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
              findFiles={findFiles}
              onAdd={(kind) =>
                kind === "file" ? void pickFiles() : setContextKind(kind)
              }
              commands={[
                ...commands,
                ...(s.reportedCommands[agent?.id || ""] || []).filter(
                  (c) => !commands.some((x) => x.name === c.name),
                ),
              ]}
              members={
                session?.mode === "team"
                  ? availableRoles(s.roles, s.detections)
                  : []
              }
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
            <div className="composer-bottom">
              <div className="composer-add">
                <Menu
                  label="添加内容"
                  trigger={<Plus size={19} />}
                  items={[
                    {
                      label: "添加文件或图片",
                      onSelect: () => void pickFiles(),
                    },
                    {
                      label: "添加 Skill",
                      onSelect: () => setContextKind("skill"),
                    },
                    {
                      label: "添加文件引导",
                      onSelect: () => setContextKind("rule"),
                    },
                    {
                      label: "添加知识库",
                      onSelect: () => setContextKind("knowledge"),
                    },
                  ]}
                />
                {contextKind && (
                  <ContextPicker
                    kind={contextKind}
                    selected={session?.contextIds || []}
                    onChange={(contextIds) =>
                      patch({ contextIds, nativeIds: {} })
                    }
                    onClose={() => setContextKind(null)}
                  />
                )}
              </div>
              <PermissionPicker
                value={
                  session?.permissionMode || s.defaultPermissionMode || "auto"
                }
                onChange={(permissionMode) => {
                  void setSessionPermission(
                    session?.id || "",
                    permissionMode,
                  ).catch((e) => s.notify(errorText(e)));
                }}
              />
              {session && <DevicePicker session={session} patch={patch} disabled={busy} />}
              <span className="composer-spacer" />
              {session?.mode === "team" ? (
                <RoleDirectory
                  session={session}
                  disabled={busy}
                  onEdit={(r) =>
                    setEditing(
                      r || {
                        id: uid(),
                        name: "",
                        agentId: agent?.id || "",
                        profileId: "",
                        identity: "",
                        color: "#7b7b7b",
                      },
                    )
                  }
                />
              ) : (
                <Select
                  label="选择 Agent"
                  value={agent?.id || ""}
                  options={installed.map((a) => ({
                    value: a.id,
                    label: a.name,
                  }))}
                  placeholder="无可用 Agent"
                  onValueChange={(v) =>
                    { if (session) rememberAgentSelection(session); patch({
                      agentId: v,
                      ...agentSelection(v),
                      nativeIds: {},
                    }); }
                  }
                />
              )}
              {session?.mode !== "team" && (
                <ProviderInstancePicker
                  agent={agent}
                  value={session?.providerInstanceId}
                  disabled={false}
                  onChange={(providerInstanceId) =>
                    patch({
                      providerInstanceId,
                      nativeModel: undefined,
                      reasoningEffort: undefined,
                    })
                  }
                />
              )}
              {session?.mode !== "team" && (
                <ModelPicker
                  agent={
                    agent
                      ? { ...agent, instanceId: session?.providerInstanceId }
                      : undefined
                  }
                  session={session}
                  disabled={false}
                  patch={patch}
                />
              )}
              <ComposerSendButton
                busy={busy}
                title={busy ? "停止任务" : "发送任务"}
                aria-label={busy ? "停止任务" : "发送任务"}
                disabled={
                  !busy &&
                  ((!text.trim() && !attachments.length) ||
                    importing ||
                    pendingDesignReferences.length > 0)
                }
                onClick={() => (busy ? void s.stop() : void submit())}
              />
            </div>
          </ComposerSurface>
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
}: {
  session: Session;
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
    <div className="messages">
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
