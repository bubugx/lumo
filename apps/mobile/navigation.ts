import { useEffect, useRef, useState } from "react";
import { BackHandler, Platform } from "react-native";
type Tab = "tasks" | "new" | "device" | "settings" | "search" | "lumo";
type Route = { tab: Tab; sessionId: string };
const home: Route = { tab: "new", sessionId: "" };
function readRoute(): Route {
  if (Platform.OS !== "web") return home;
  const [hash, query = ""] = location.hash.slice(1).split("?");
  if (
    hash === "/tasks" ||
    hash === "/device" ||
    hash === "/settings" ||
    hash === "/search" ||
    hash === "/lumo"
  )
    return {
      tab:
        hash === "/tasks"
          ? "tasks"
          : hash === "/lumo"
            ? "lumo"
            : hash === "/search"
              ? "search"
              : hash === "/settings"
                ? "settings"
                : "device",
      sessionId: new URLSearchParams(query).get("chat") || "",
    };
  if (hash.startsWith("/chat/")) {
    try {
      return { tab: "new", sessionId: decodeURIComponent(hash.slice(6)) };
    } catch {
      return home;
    }
  }
  return {
    tab: hash === "/device" ? "device" : "new",
    sessionId: "",
  };
}
const key = (route: Route) =>
  route.tab === "tasks" ||
  route.tab === "lumo" ||
  route.tab === "device" ||
  route.tab === "settings" ||
  route.tab === "search"
    ? `/${route.tab}${route.sessionId ? `?chat=${encodeURIComponent(route.sessionId)}` : ""}`
    : route.sessionId
      ? `/chat/${encodeURIComponent(route.sessionId)}`
      : `/${route.tab}`;
export function useMobileNavigation() {
  const [route, setRoute] = useState(readRoute);
  const current = useRef(route);
  current.current = route;
  const stack = useRef<Route[]>([home]);
  useEffect(() => {
    if (Platform.OS === "web") {
      if (!history.state?.lumoMobile) {
        history.replaceState({ lumoMobile: true, route: home }, "", "#/new");
        if (key(route) !== key(home))
          history.pushState({ lumoMobile: true, route }, "", "#" + key(route));
      }
      const pop = () => setRoute(readRoute());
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
  useEffect(() => {
    if (Platform.OS === "web") {
      if (key(history.state?.route || home) !== key(route))
        history.pushState({ lumoMobile: true, route }, "", "#" + key(route));
    } else if (key(stack.current.at(-1) || home) !== key(route)) stack.current.push(route);
  }, [route]);
  return {
    ...route,
    navigate: (tab: Tab, sessionId: string) => setRoute({ tab, sessionId }),
    setTab: (tab: Tab) => setRoute((previous) => ({ ...previous, tab })),
    setSessionId: (sessionId: string) => setRoute((previous) => ({ ...previous, sessionId })),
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
