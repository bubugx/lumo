import { create } from "zustand";
import {isTerminalActivity} from "./activity";
import { useHub } from "./store";
export const useToolRequest = create<{
  sessionId: string;
  messageId: string;
  blockId: string;
  revision: number;
}>(() => ({ sessionId: "", messageId: "", blockId: "", revision: 0 }));
export function openToolActivity(
  sessionId: string,
  messageId: string,
  blockId: string,
) {
  useToolRequest.setState((s) => ({
    sessionId,
    messageId,
    blockId,
    revision: s.revision + 1,
  }));
  const message=useHub.getState().sessions.find(s=>s.id===sessionId)?.messages.find(m=>m.id===messageId);
  const block=message?.blocks.find(b=>b.id===blockId);
  useHub
    .getState()
    .update({
      tool: block&&isTerminalActivity(block)?"terminal":"activity",
      pluginId: "",
      pluginSurface: "",
      page: "workbench",
    });
}
