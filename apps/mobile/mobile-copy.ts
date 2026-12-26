import { createLocaleStore, getBrowserLanguage, translate } from "@lumo/i18n";
import { remoteMessage } from "@lumo/i18n/remote-messages";
import type { SavedDevice } from "@lumo/protocol/remote-types";

export const mobileLanguageStorageKey = "lumo.mobile.language";

let readSystemLanguage: () => string | undefined = getBrowserLanguage;

function readBrowserPreference() {
  try {
    return typeof window === "undefined"
      ? undefined
      : window.localStorage.getItem(mobileLanguageStorageKey);
  } catch {
    return undefined;
  }
}

export const mobileLanguage = createLocaleStore({
  readPreference: readBrowserPreference,
  getSystemLanguage: () => readSystemLanguage(),
});

export function configureDeviceLanguageSource(readLanguage: () => string | undefined) {
  readSystemLanguage = readLanguage;
  mobileLanguage.refreshSystemLanguage();
}

export function localize(chinese: string, english: string, ...values: unknown[]): string {
  const message = translate(mobileLanguage.getLocale(), chinese, english);
  if (!values.length) return message;
  return message.replace(/\{(\d+)\}/g, (_, index: string) =>
    String(values[Number(index) - 1] ?? ""),
  );
}

export function mobileDeviceLabel(device: SavedDevice | undefined) {
  if (!device) return localize("电脑", "Computer");
  const fallback = !device.customName && !device.computerId && /^电脑 (\d+)$/.exec(device.name);
  return fallback ? localize("电脑 {1}", "Computer {1}", fallback[1]) : device.name;
}

export function connectionMessage(message: string | undefined) {
  return remoteMessage(mobileLanguage.getLocale(), message);
}
