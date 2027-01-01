import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { BackHandler, Platform } from "react-native";
const paths = {
  tasks: "/tasks",
  device: "/device",
  settings: "/settings",
  shares: "/settings/shares",
  search: "/search",
  lumo: "/lumo",
  team: "/team",
} as const;
type Tab = "new" | keyof typeof paths;
type Route = { tab: Tab; sessionId: string; teamMessageId?: string };
const home: Route = { tab: "new", sessionId: "" };
function readRoute(): Route {
  if (Platform.OS !== "web") return home;
  const [hash, query = ""] = location.hash.slice(1).split("?");
  const tab = (Object.keys(paths) as (keyof typeof paths)[]).find((page) => paths[page] === hash);
  if (tab) {
    const params = new URLSearchParams(query);
    return {
      tab,
      sessionId: params.get("chat") || "",
      teamMessageId: tab === "team" ? params.get("message") || undefined : undefined,
    };
  }
  if (hash.startsWith("/chat/")) {
    try {
      return { tab: "new", sessionId: decodeURIComponent(hash.slice(6)) };
    } catch {
      return home;
    }
  }
  return home;
}
const key = (route: Route) => {
  if (route.tab === "new")
    return route.sessionId ? `/chat/${encodeURIComponent(route.sessionId)}` : "/new";
  const query = [
    route.sessionId && `chat=${encodeURIComponent(route.sessionId)}`,
    route.tab === "team" &&
      route.teamMessageId &&
      `message=${encodeURIComponent(route.teamMessageId)}`,
  ]
    .filter(Boolean)
    .join("&");
  return paths[route.tab] + (query ? "?" + query : "");
};

type BrowserEntry = { lumoMobile: true; route: Route; index: number; overlay?: true };
let browserEntry: BrowserEntry | undefined;
const browserOverlays = new Set<() => boolean>();

function readBrowserEntry(): BrowserEntry | undefined {
  return history.state?.lumoMobile ? history.state : undefined;
}

function writeBrowserEntry(route: Route, replace = false, overlay?: true) {
  const index = (readBrowserEntry()?.index ?? 0) + (replace ? 0 : 1);
  const entry: BrowserEntry = { lumoMobile: true, route, index, overlay };
  history[replace ? "replaceState" : "pushState"](entry, "", "#" + key(route));
  browserEntry = entry;
}

function ensureBrowserEntry() {
  const saved = readBrowserEntry();
  if (saved && typeof saved.index === "number") {
    browserEntry = saved;
  } else {
    const route = readRoute();
    writeBrowserEntry(saved ? route : home, true);
    if (!saved && key(route) !== key(home)) writeBrowserEntry(route);
  }
}

/** One same-route history entry protects the top overlay from browser back. */
export function useBrowserOverlayBack(
  enabled: boolean,
  onBack: () => void,
  keepEntryOnBack = false,
) {
  const latest = useRef({ onBack, keepEntryOnBack });
  latest.current = { onBack, keepEntryOnBack };
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || !enabled) return;
    const close = () => {
      const { onBack, keepEntryOnBack } = latest.current;
      onBack();
      return keepEntryOnBack;
    };
    browserOverlays.add(close);
    ensureBrowserEntry();
    if (!browserEntry?.overlay) writeBrowserEntry(readRoute(), false, true);
    return () => {
      browserOverlays.delete(close);
    };
  }, [enabled]);
}

function handleOverlayBack(route: Route) {
  const previous = browserEntry;
  browserEntry = readBrowserEntry();
  if (!previous?.overlay || !browserEntry || browserEntry.index >= previous.index) return false;
  const close = [...browserOverlays].at(-1);
  if (!close) {
    // A close button leaves a reusable entry. Skip it on the next browser back.
    if (key(previous.route) !== key(route)) return false;
    history.back();
    return true;
  }
  // A browser can skip a same-URL entry. Recover the owning route before
  // invoking the close handler, so the conversation itself never switches.
  if (key(previous.route) !== key(route)) writeBrowserEntry(previous.route);
  const destination = browserEntry;
  const keepEntry = close();
  // Nested content can step back inside the same overlay. Restore its entry before another Back.
  if (keepEntry && !browserEntry?.overlay) {
    writeBrowserEntry(previous.route, false, true);
    return true;
  }
  requestAnimationFrame(() => {
    // Back may have closed a child view while leaving its parent overlay open.
    if (browserOverlays.size && browserEntry === destination && !browserEntry?.overlay)
      writeBrowserEntry(previous.route, false, true);
  });
  return true;
}

export function useMobileNavigation() {
  const [route, setRoute] = useState(readRoute);
  const current = useRef(route);
  current.current = route;
  const stack = useRef<Route[]>([home]);
  const replace = useCallback((tab: Tab, sessionId: string) => {
    const destination = { tab, sessionId };
    if (Platform.OS === "web") writeBrowserEntry(destination, true);
    else stack.current[stack.current.length - 1] = destination;
    setRoute(destination);
  }, []);
  useLayoutEffect(() => {
    if (Platform.OS === "web") {
      ensureBrowserEntry();
      const pop = () => {
        const destination = readRoute();
        if (!handleOverlayBack(destination) && key(destination) !== key(current.current))
          setRoute(destination);
      };
      window.addEventListener("popstate", pop);
      return () => window.removeEventListener("popstate", pop);
    }
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (key(current.current) === key(home)) return false;
      stack.current.pop();
      setRoute(stack.current.at(-1) || home);
      return true;
    });
    return () => back.remove();
  }, []);
  useLayoutEffect(() => {
    if (Platform.OS === "web") {
      const saved = readBrowserEntry();
      if (key(saved?.route || home) !== key(route)) writeBrowserEntry(route, !!saved?.overlay);
    } else if (key(stack.current.at(-1) || home) !== key(route)) stack.current.push(route);
  }, [route]);
  return {
    ...route,
    navigate: (tab: Tab, sessionId: string, teamMessageId?: string) =>
      setRoute({ tab, sessionId, teamMessageId }),
    replace,
    setTab: (tab: Tab) => setRoute((previous) => ({ ...previous, tab, teamMessageId: undefined })),
    setSessionId: (sessionId: string) =>
      setRoute((previous) => ({ ...previous, sessionId, teamMessageId: undefined })),
    back: () => {
      if (Platform.OS === "web") history.back();
      else {
        if (stack.current.length > 1) stack.current.pop();
        setRoute(stack.current.at(-1) || home);
      }
    },
    showSessions: () => setRoute(home),
  };
}
