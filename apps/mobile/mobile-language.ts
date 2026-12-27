import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getLocales, useLocales } from "expo-localization";
import { parseLanguagePreference, type LanguagePreference } from "@lumo/i18n";
import { configureUiLocale } from "@lumo/ui/locale";
import {
  configureDeviceLanguageSource,
  localize,
  mobileLanguage,
  mobileLanguageStorageKey,
} from "./mobile-copy";
import { warn } from "./mobile-theme";

const web = Platform.OS === "web";
let pendingNativeSave = Promise.resolve();
if (!web) configureDeviceLanguageSource(() => getLocales()[0]?.languageTag);
configureUiLocale(mobileLanguage);

export function useMobileLocale() {
  return useSyncExternalStore(mobileLanguage.subscribe, mobileLanguage.getLocale);
}

export function useMobileLanguagePreference() {
  return useSyncExternalStore(mobileLanguage.subscribe, mobileLanguage.getPreference);
}

export async function setMobileLanguagePreference(preference: LanguagePreference) {
  mobileLanguage.setPreference(preference);
  try {
    if (web) window.localStorage.setItem(mobileLanguageStorageKey, preference);
    else {
      pendingNativeSave = pendingNativeSave
        .catch(() => {})
        .then(() => AsyncStorage.setItem(mobileLanguageStorageKey, preference));
      await pendingNativeSave;
    }
  } catch {
    if (mobileLanguage.getPreference() === preference)
      warn(
        localize(
          "无法保存语言设置，请重试。",
          "Could not save the language preference. Try again.",
        ),
      );
  }
}

export function useMobileLanguageLifecycle() {
  const [ready, setReady] = useState(web);
  const locale = useMobileLocale();
  const deviceLanguage = useLocales()[0]?.languageTag;

  useEffect(() => {
    mobileLanguage.refreshSystemLanguage();
  }, [deviceLanguage]);

  useEffect(() => {
    if (web) {
      const update = (event: StorageEvent) => {
        if (event.key === mobileLanguageStorageKey || event.key === null) {
          mobileLanguage.setPreference(parseLanguagePreference(event.newValue));
        }
      };
      window.addEventListener("storage", update);
      return () => window.removeEventListener("storage", update);
    }

    let mounted = true;
    void AsyncStorage.getItem(mobileLanguageStorageKey)
      .then((preference) => {
        if (mounted) mobileLanguage.setPreference(parseLanguagePreference(preference));
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setReady(true);
      });
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") mobileLanguage.refreshSystemLanguage();
    });
    return () => {
      mounted = false;
      foreground.remove();
    };
  }, []);

  useEffect(() => {
    if (web) document.documentElement.lang = locale;
  }, [locale]);

  return { ready, locale };
}
