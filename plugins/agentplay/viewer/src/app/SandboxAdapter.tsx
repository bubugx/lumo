import { useSyncExternalStore } from "react";
import {
  unstable_createAdapterProvider as createAdapterProvider,
  type unstable_UseAdapterHook as UseAdapterHook,
} from "nuqs/adapters/custom";
const subscribe = (callback: () => void) => {
  window.addEventListener("hashchange", callback);
  window.addEventListener("popstate", callback);
  window.addEventListener("agentplay:query", callback);
  return () => {
    window.removeEventListener("hashchange", callback);
    window.removeEventListener("popstate", callback);
    window.removeEventListener("agentplay:query", callback);
  };
};
let query = "";
export const queryString = () => query;
let last = "",
  cached = new URLSearchParams();
const snapshot = () => {
  const text = queryString();
  if (text !== last) {
    last = text;
    cached = new URLSearchParams(text);
  }
  return cached;
};
const useAdapter: UseAdapterHook = () => ({
  searchParams: useSyncExternalStore(subscribe, snapshot, snapshot),
  updateUrl: (search, options) => {
    query = search.toString();
    window.dispatchEvent(new Event("agentplay:query"));
  },
  getSearchParamsSnapshot: snapshot,
});
export const SandboxAdapter = createAdapterProvider(useAdapter);
