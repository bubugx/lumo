import { computerObjectId } from "./computer-identity";
import { useComputerWorkspace } from "./computer-workspace";
import { create } from "zustand";
import { isTerminalActivity } from "./activity";
import { useHub } from "./store";
import { teamChatKeyFromToolContext, useToolDock } from "./tool-dock";

export function canFocusTool(sessionId: string, source: "user" | "agent") {
  const { activeSession, page } = useHub.getState();
  if (page === "workbench" && teamChatKeyFromToolContext(useToolDock.getState().context))
    return false;
  const remote = useComputerWorkspace.getState().active;
  const current = remote ? computerObjectId(remote.deviceId, remote.sessionId) : activeSession;
  return (
    sessionId === current &&
    (source === "user" ||
      (page === "workbench" && !globalThis.document?.querySelector(".modal-shade")))
  );
}

export const useToolRequest = create<{
  sessionId: string;
  messageId: string;
  blockId: string;
  revision: number;
}>(() => ({ sessionId: "", messageId: "", blockId: "", revision: 0 }));
export function openToolActivity(sessionId: string, messageId: string, blockId: string) {
  useToolRequest.setState((s) => ({
    sessionId,
    messageId,
    blockId,
    revision: s.revision + 1,
  }));
  const message = useHub
    .getState()
    .sessions.find((s) => s.id === sessionId)
    ?.messages.find((m) => m.id === messageId);
  const block = message?.blocks.find((b) => b.id === blockId);
  useHub.getState().update({
    tool: block && isTerminalActivity(block) ? "terminal" : "activity",
    pluginId: "",
    pluginSurface: "",
    page: "workbench",
  });
}
