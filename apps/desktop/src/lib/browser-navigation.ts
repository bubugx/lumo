import { create } from "zustand";
import { useHub } from "./store";
import { normalizeBrowserUrl } from "./browser";

export const useBrowserRequest = create<{
  url: string;
  revision: number;
  tabId?: string;
  sessionId?: string;
}>(() => ({ url: "", revision: 0 }));
export function openWorkspaceBrowser(input: string, tabId?: string, sessionId = useHub.getState().activeSession) {
  const url = normalizeBrowserUrl(input);
  useBrowserRequest.setState((s) => ({ url, tabId, sessionId, revision: s.revision + 1 }));
  if(sessionId !== useHub.getState().activeSession) return;
  useHub.getState().update({
    tool: "browser",
    page: "workbench",
    pluginId: "",
    pluginSurface: "",
  });
}
