import { t as translate } from "../lib/i18n";
import { useCallback, useEffect, useRef } from "react";
import { patchSession, useHub } from "../lib/store";
import { useToolDock, type ToolTab } from "../lib/tool-dock";
import { Conversation } from "./Conversation";
import { computerReference } from "../lib/computer-identity";
import { lazyView } from "./lazy-view";

const ComputerConversation = lazyView(() =>
  import("./ComputerConversation").then((module) => ({ default: module.ComputerConversation })),
);

export function SideChat({ tab, visible }: { tab: ToolTab; visible: boolean }) {
  const host = useRef<HTMLElement>(null);
  const remote = computerReference(tab.sideSessionId);
  useEffect(() => {
    const dock = useToolDock.getState();
    const current = dock.tabs.find((item) => item.id === tab.id);
    if (!visible || !current || current.sideSessionId) return;
    const hub = useHub.getState();
    const source = hub.sessions.find((session) => session.id === tab.sessionId);
    const target = hub.newSession("single", source?.workspaceId || "", { activate: false });
    if (!target) return;
    patchSession(target.id, (session) => ({
      ...session,
      name: translate(
        "侧边聊天 · {0}",
        "Side Chat {0}",
        source?.name || translate("对话引用", "Dialogue quotes"),
      ).slice(0, 120),
      renamed: true,
      titleStatus: undefined,
      ...(source && {
        agentId: source.agentId,
        providerInstanceId: source.providerInstanceId,
        profileId: source.profileId,
        nativeModel: source.nativeModel,
        reasoningEffort: source.reasoningEffort,
        permissionMode: source.permissionMode || "auto",
        directory: source.directory,
        filePath: source.filePath,
        workspaceIds: source.workspaceIds,
        projectDirectories: source.projectDirectories,
        projectRevision: source.projectRevision,
      }),
    }));
    dock.patch(tab.id, { sideSessionId: target.id });
  }, [tab.id, tab.sessionId, tab.sideSessionId, visible]);

  useEffect(() => {
    if (!visible || !tab.sideSessionId) return;
    const frame = requestAnimationFrame(() =>
      host.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [tab.sideSessionId, visible]);

  const removeReferences = useCallback(
    (ids: string[]) => {
      const dock = useToolDock.getState();
      const current = dock.tabs.find((item) => item.id === tab.id);
      dock.patch(tab.id, {
        textReferences: current?.textReferences?.filter((reference) => !ids.includes(reference.id)),
      });
    },
    [tab.id],
  );

  return (
    <section className="side-chat" aria-label={translate("侧边聊天", "Side chat.")} ref={host}>
      {remote && visible ? (
        <ComputerConversation
          key={tab.sideSessionId}
          target={{ deviceId: remote.deviceId, sessionId: remote.id }}
          embedded
          sideChat
        />
      ) : tab.sideSessionId && !remote ? (
        <Conversation
          sessionId={tab.sideSessionId}
          embedded
          hidden={!visible}
          textReferences={tab.textReferences}
          onRemoveTextReferences={removeReferences}
        />
      ) : null}
    </section>
  );
}
