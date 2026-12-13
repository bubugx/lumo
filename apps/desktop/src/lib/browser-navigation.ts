import { useHub } from "./store";
import { normalizeBrowserUrl } from "./browser";
import { useToolDock } from "./tool-dock";
import { canFocusTool } from "./tool-navigation";

export function openWorkspaceBrowser(
  input: string,
  tabId?: string,
  sessionId = useHub.getState().activeSession,
  source: "user" | "agent" = "user",
) {
  const url = normalizeBrowserUrl(input);
  const hub = useHub.getState();
  const foreground = canFocusTool(sessionId, source);
  const dock = useToolDock.getState();
  const tabs = dock.tabs.filter((tab) => tab.kind === "browser" && tab.sessionId === sessionId);
  const existing = tabs.find((tab) => (tabId ? tab.browserId === tabId : tab.url === url));
  const empty = foreground ? tabs.find((tab) => !tab.url && !tab.browserId) : undefined;
  dock.open(
    "browser",
    {
      sessionId,
      browserId: tabId || existing?.browserId,
      url,
      title: new URL(url).host,
    },
    existing?.id || empty?.id,
    foreground,
  );
  if (!foreground) return;
  hub.update({
    tool: "browser",
    page: "workbench",
    pluginId: "",
    pluginSurface: "",
  });
}
