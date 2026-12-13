import { composerReferenceSources } from "../lib/composer-references";
import { lumoMention } from "../lib/lumo-guide";
import { availableRoles } from "../lib/role-mode";
import { useEffect, useRef, useState } from "react";
import { MessageSquareText } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { agentSelection } from "../lib/agent-selection";
import { errorText } from "../lib/bridge";
import { sessionBusy } from "../lib/sessions";
import { patchSession, setSessionPermission, useHub } from "../lib/store";
import { useToolDock, type ToolTab } from "../lib/tool-dock";
import type { PermissionMode, Session } from "../lib/types";
import { TextReferences } from "./TextReferences";
import { MessageView } from "./Message";
import { ComposerAttachments, useComposerAttachments } from "./ComposerAttachments";
import { ComposerContexts, type ContextKind } from "./ComposerControls";
import { ComposerSendButton, ComposerSurface } from "./ComposerSurface";
import { Tooltip } from "./Tooltip";
import { ConversationComposerToolbar } from "./ConversationComposerToolbar";
import { RichEditor, type RichEditorHandle } from "./RichEditor";

export function SideChat({ tab, visible }: { tab: ToolTab; visible: boolean }) {
  const {
    session,
    source,
    agents,
    detections,
    defaultPermissionMode,
    notify,
    resources,
    roles,
    plugins,
  } = useHub(
    useShallow((s) => ({
      session: s.sessions.find((item) => item.id === tab.sideSessionId),
      source: s.sessions.find((item) => item.id === tab.sessionId),
      agents: s.agents,
      detections: s.detections,
      defaultPermissionMode: s.defaultPermissionMode,
      notify: s.notify,
      resources: s.resources,
      roles: s.roles,
      plugins: s.plugins,
    })),
  );
  const [draft, setDraft] = useState({ value: "", mentions: [] as string[] });
  const [draftSettings, setDraftSettings] = useState<Partial<Session>>({});
  const [contextKind, setContextKind] = useState<ContextKind | null>(null);
  const [savingPermission, setSavingPermission] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const input = useRef<RichEditorHandle>(null);
  const messages = useRef<HTMLDivElement>(null);
  const { attachments, setAttachments, importing, addAttachments, pickFiles } =
    useComposerAttachments(session?.id, input, notify);
  const running = !!session && sessionBusy(session);
  const installed = agents.filter((agent) =>
    detections.some((d) => d.id === agent.id && d.installed),
  );
  const inherited = session || source;
  const settings = {
    workspaceId: inherited?.workspaceId ?? "",
    agentId: inherited?.agentId,
    providerInstanceId: inherited?.providerInstanceId,
    profileId: inherited?.profileId ?? "",
    nativeModel: inherited?.nativeModel,
    reasoningEffort: inherited?.reasoningEffort,
    permissionMode: inherited
      ? inherited.permissionMode || "auto"
      : defaultPermissionMode || "auto",
    contextIds: session?.contextIds || [],
    ...(session ? {} : draftSettings),
  };
  const agent = installed.find((candidate) => candidate.id === settings.agentId) || installed[0];
  const selection =
    agent && agent.id !== settings.agentId
      ? { ...settings, ...agentSelection(agent.id), agentId: agent.id }
      : settings;
  const permission = selection.permissionMode || "auto";
  const canSend = !!(draft.value.trim() || attachments.length) && !importing && !savingPermission;

  useEffect(() => {
    if (visible) input.current?.focus();
  }, [visible]);

  useEffect(() => {
    const node = messages.current;
    if (node && visible) node.scrollTop = node.scrollHeight;
  }, [session?.messages.length, visible]);

  const patch = (data: Partial<Session>) => {
    if (session) patchSession(session.id, (current) => ({ ...current, ...data }));
    else setDraftSettings((current) => ({ ...current, ...data }));
  };

  const changePermission = async (mode: PermissionMode) => {
    if (!session) {
      patch({ permissionMode: mode });
      return;
    }
    setSavingPermission(true);
    try {
      await setSessionPermission(session.id, mode, { rememberDefault: false });
    } catch (error) {
      notify(errorText(error));
    } finally {
      setSavingPermission(false);
    }
  };

  const send = async () => {
    if (!canSend || running || sendingRef.current) return;
    if (!agent) {
      notify("侧边会话的 Agent CLI 尚未就绪，请检查 Agent 配置");
      return;
    }
    const hub = useHub.getState();
    const target = session || hub.newSession("single", selection.workspaceId, { activate: false });
    if (!target) return;
    if (!session || target.agentId !== agent.id) {
      patchSession(target.id, (current) => ({
        ...current,
        agentId: agent.id,
        providerInstanceId: selection.providerInstanceId,
        profileId: selection.profileId || "",
        nativeModel: selection.nativeModel,
        reasoningEffort: selection.reasoningEffort,
        permissionMode: permission,
        contextIds: selection.contextIds,
        nativeIds: {},
        ...(!session && {
          name: `侧边聊天 · ${source?.name || "对话引用"}`.slice(0, 120),
          renamed: true,
          titleStatus: undefined,
          directory: source?.directory,
          filePath: source?.filePath,
        }),
      }));
    }
    if (!session) useToolDock.getState().patch(tab.id, { sideSessionId: target.id });
    sendingRef.current = true;
    setSending(true);
    setDraft({ value: "", mentions: [] });
    setAttachments([]);
    try {
      await hub.send(draft.value, attachments, {
        sessionId: target.id,
        mentionIds: draft.mentions,
        textReferences: tab.textReferences,
      });
      removeReferences(tab.textReferences?.map((reference) => reference.id) || []);
    } catch (error) {
      setDraft((current) => (current.value ? current : draft));
      setAttachments((current) => [...attachments, ...current]);
      notify(errorText(error));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const removeReferences = (ids: string[]) => {
    const dock = useToolDock.getState();
    const current = dock.tabs.find((item) => item.id === tab.id);
    dock.patch(tab.id, {
      textReferences: current?.textReferences?.filter((reference) => !ids.includes(reference.id)),
    });
  };

  return (
    <section className="side-chat" aria-label="侧边聊天">
      <div className="side-chat-history" ref={messages}>
        {session?.messages.length ? (
          <div className="side-chat-messages">
            {session.messages.map((message) => (
              <MessageView key={message.id} message={message} sessionId={session.id} />
            ))}
          </div>
        ) : (
          <div className="side-chat-empty">
            <div className="side-chat-empty-icon" aria-hidden="true">
              <MessageSquareText size={22} strokeWidth={1.7} />
            </div>
            <h2>侧边聊天</h2>
            <p>围绕当前话题单独提问，主会话可以继续进行。</p>
          </div>
        )}
      </div>
      <ComposerSurface className="side-chat-composer">
        <TextReferences references={tab.textReferences || []} onRemove={removeReferences} />
        {!!selection.contextIds?.length && (
          <ComposerContexts
            ids={selection.contextIds}
            resources={resources}
            onRemove={(id) =>
              patch({
                contextIds: selection.contextIds?.filter((item) => item !== id),
                nativeIds: {},
              })
            }
          />
        )}
        <ComposerAttachments
          attachments={attachments}
          importing={importing}
          onRemove={(id) => setAttachments((current) => current.filter((item) => item.id !== id))}
        />
        <RichEditor
          ref={input}
          value={draft.value}
          onChange={(value, mentions) => setDraft({ value, mentions })}
          members={availableRoles(roles, detections)}
          resources={[lumoMention]}
          mentionSources={composerReferenceSources(plugins)}
          onFiles={addAttachments}
          onAdd={(kind) => (kind === "file" ? void pickFiles() : setContextKind(kind))}
          onSubmit={() => void send()}
          label="侧边问题"
          placeholder={tab.textReferences?.length ? "针对引用内容提问…" : "输入你的问题…"}
        />
        <ConversationComposerToolbar
          session={selection}
          agent={agent}
          installed={installed}
          permission={permission}
          onPermissionChange={(mode) => void changePermission(mode)}
          onPickFiles={() => void pickFiles()}
          contextKind={contextKind}
          onContextKindChange={setContextKind}
          patch={patch}
          disabled={sending || savingPermission}
        >
          <Tooltip label={running ? "停止侧边任务" : "发送侧边问题"} side="top">
            <ComposerSendButton
              type="button"
              busy={running}
              disabled={!running && (sending || !canSend)}
              aria-label={running ? "停止侧边任务" : "发送侧边问题"}
              onClick={() => {
                if (running && session)
                  void useHub
                    .getState()
                    .stop(session.id)
                    .catch((error) => notify(errorText(error)));
                else void send();
              }}
            />
          </Tooltip>
        </ConversationComposerToolbar>
      </ComposerSurface>
    </section>
  );
}
