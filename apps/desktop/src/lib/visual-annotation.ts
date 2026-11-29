import { call } from "./bridge";
import type { PluginDraft } from "./plugin-composer";
import { useHub } from "./store";
import type { Attachment } from "./types";

export async function attachVisualAnnotation(sessionId: string, name: string, data: string) {
  const checkSession = () => {
    const state = useHub.getState();
    if (!sessionId || state.activeSession !== sessionId ||
      !state.sessions.some(session => session.id === sessionId && !session.archivedAt))
      throw Error("请在目标会话中重新打开圈画");
    return state;
  };
  checkSession();
  const attachment = await call<Attachment>("import_attachment", { sessionId, name, data });
  checkSession().update({ page: "workbench" });
  const draft: PluginDraft = { text: "", mode: "append", sessionId, attachments: [attachment] };
  window.dispatchEvent(new CustomEvent("lumo:compose", { detail: draft }));
}
