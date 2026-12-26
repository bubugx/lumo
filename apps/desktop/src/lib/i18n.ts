import {
  createLocaleStore,
  getBrowserLanguage,
  parseLanguagePreference,
  translate,
  type LanguagePreference,
} from "@lumo/i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSyncExternalStore } from "react";
import { isLumoDesktop } from "./desktop-surface";

const storageKey = "lumo.language";
let nativeSystemLanguage: string | undefined;
let nativeLanguageRevision = -1;
const store = createLocaleStore({
  readPreference() {
    try {
      return globalThis.localStorage?.getItem(storageKey);
    } catch {
      return undefined;
    }
  },
  getSystemLanguage: () => nativeSystemLanguage ?? getBrowserLanguage(),
});

export const { getLocale, subscribe: subscribeLocale } = store;
export function useLocale() {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}
export function useLanguagePreference() {
  return useSyncExternalStore(subscribeLocale, store.getPreference, store.getPreference);
}

export function t(chinese: string, english: string, ...values: unknown[]): string {
  return translate(getLocale(), chinese, english, ...values);
}

interface NativeLanguage {
  preference: LanguagePreference;
  systemLanguage: string;
  revision: number;
}

function applyNativeLanguage({ preference, systemLanguage, revision }: NativeLanguage) {
  if (revision < nativeLanguageRevision) return;
  nativeLanguageRevision = revision;
  nativeSystemLanguage = systemLanguage;
  store.setPreference(parseLanguagePreference(preference));
}

export async function setLanguagePreference(preference: LanguagePreference) {
  if (isLumoDesktop()) {
    const applied = await invoke<NativeLanguage>("set_app_language", { preference });
    applyNativeLanguage(applied);
    return;
  }
  globalThis.localStorage?.setItem(storageKey, preference);
  store.setPreference(preference);
}

let initialized: Promise<void> | undefined;
export function initializeLocale() {
  return (initialized ??= (async () => {
    const updateDocument = () => {
      if (document.documentElement.lang === getLocale()) return;
      document.documentElement.lang = getLocale();
      window.dispatchEvent(new Event("lumo:language-change"));
    };
    subscribeLocale(updateDocument);
    updateDocument();
    if (isLumoDesktop()) {
      const refresh = () => invoke<NativeLanguage>("get_app_language").then(applyNativeLanguage);
      const guardedRefresh = () => refresh().catch(store.refreshSystemLanguage);
      await listen<NativeLanguage>(
        "lumo-language-changed",
        ({ payload }) => applyNativeLanguage(payload),
        { target: getCurrentWindow().label },
      ).catch(() => {});
      window.addEventListener("focus", guardedRefresh);
      window.addEventListener("languagechange", guardedRefresh);
      await guardedRefresh();
    } else {
      window.addEventListener("languagechange", store.refreshSystemLanguage);
      window.addEventListener("storage", (event) => {
        if (event.key === storageKey || event.key === null) {
          store.setPreference(parseLanguagePreference(event.newValue));
        }
      });
    }
  })());
}
