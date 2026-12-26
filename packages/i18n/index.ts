export type Locale = "zh-CN" | "en";
export type LanguagePreference = "system" | Locale;

export function parseLanguagePreference(value: unknown): LanguagePreference {
  return value === "zh-CN" || value === "en" ? value : "system";
}

export function resolveLocale(
  preference: LanguagePreference,
  systemLanguage?: string | null,
): Locale {
  if (preference !== "system") return preference;
  return /^zh(?:$|[-_])/i.test(systemLanguage?.trim() ?? "") ? "zh-CN" : "en";
}

export function getBrowserLanguage(): string | undefined {
  return globalThis.navigator?.languages?.[0] || globalThis.navigator?.language;
}

export function translate(locale: Locale, chinese: string, english: string): string {
  return locale === "zh-CN" ? chinese : english;
}

interface LocaleStoreOptions {
  readPreference?: () => unknown;
  writePreference?: (preference: LanguagePreference) => void;
  getSystemLanguage?: () => string | null | undefined;
}

export function createLocaleStore({
  readPreference,
  writePreference,
  getSystemLanguage = getBrowserLanguage,
}: LocaleStoreOptions = {}) {
  let preference = parseLanguagePreference(readPreference?.());
  let locale = resolveLocale(preference, getSystemLanguage());
  const listeners = new Set<() => void>();
  function update(value: LanguagePreference) {
    const resolved = resolveLocale(value, getSystemLanguage());
    if (preference === value && locale === resolved) return;
    preference = value;
    locale = resolved;
    listeners.forEach((listener) => listener());
  }
  return {
    getLocale: () => locale,
    getPreference: () => preference,
    setPreference(value: LanguagePreference) {
      if (value !== preference) writePreference?.(value);
      update(value);
    },
    refreshSystemLanguage() {
      update(preference);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
