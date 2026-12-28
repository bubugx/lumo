import { useHub } from "./store";
import { normalizeBrowserUrl } from "./browser";
import { useToolDock } from "./tool-dock";
import { canFocusTool } from "./tool-navigation";
import { create } from "zustand";

/** Task links keep their owning browser context separate from the open conversation. */
export const useTaskBrowser = create<{ sessionId?: string }>(() => ({}));

export function openWorkspaceBrowser(
  input: string,
  tabId?: string,
  sessionId = useHub.getState().activeSession,
  source: "user" | "agent" = "user",
) {
  const url = normalizeBrowserUrl(input);
  const hub = useHub.getState();
  const taskPage = hub.page === "inbox" && source === "user";
  const foreground = taskPage || canFocusTool(sessionId, source);
  const dock = useToolDock.getState();
  if (taskPage) {
    dock.activateContext(sessionId);
    useTaskBrowser.setState({ sessionId });
  }
  const tabs = dock.tabs.filter((tab) => tab.kind === "browser" && tab.sessionId === sessionId);
  const existing = tabs.find((tab) => (tabId ? tab.browserId === tabId : tab.url === url));
  const empty = foreground ? tabs.find((tab) => !tab.url && !tab.browserId) : undefined;
  dock.open(
    "browser",
    {
      sessionId,
      browserId: tabId || existing?.browserId,
      url,
      ...(existing?.url !== url ? { faviconUrls: undefined } : {}),
      title: new URL(url).host,
    },
    existing?.id || empty?.id,
    foreground,
  );
  if (!foreground) return;
  hub.update({
    tool: "browser",
    page: taskPage ? "inbox" : "workbench",
    pluginId: "",
    pluginSurface: "",
  });
}
