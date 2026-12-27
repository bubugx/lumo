import { translate, type Locale } from "@lumo/i18n";

interface UiLocaleSource {
  getLocale: () => Locale;
  subscribe: (listener: () => void) => () => void;
}

let source: UiLocaleSource | undefined;

export function configureUiLocale(localeSource: UiLocaleSource) {
  source = localeSource;
}

function pluginRoot() {
  const root = globalThis.document?.documentElement;
  return root?.hasAttribute("data-lumo-plugin") ? root : undefined;
}

export function subscribeUiLocale(listener: () => void) {
  if (source) return source.subscribe(listener);
  const window = pluginRoot()?.ownerDocument.defaultView;
  window?.addEventListener("lumo:language-change", listener);
  return () => window?.removeEventListener("lumo:language-change", listener);
}

export function getUiLocale(): Locale {
  return source?.getLocale() ?? (pluginRoot()?.lang === "en" ? "en" : "zh-CN");
}

export function uiText(chinese: string, english: string, ...values: unknown[]) {
  return translate(getUiLocale(), chinese, english, ...values);
}
