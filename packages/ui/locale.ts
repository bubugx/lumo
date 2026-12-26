import { useSyncExternalStore } from "react";
import { getUiLocale, subscribeUiLocale } from "./locale-source.ts";
export { configureUiLocale, uiText } from "./locale-source.ts";

export function useUiLocale() {
  return useSyncExternalStore(subscribeUiLocale, getUiLocale, getUiLocale);
}
