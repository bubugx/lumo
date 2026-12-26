import { translate, type Locale } from "@lumo/i18n";

interface UiLocaleSource {
  getLocale: () => Locale;
  subscribe: (listener: () => void) => () => void;
}

let source: UiLocaleSource | undefined;

export function configureUiLocale(localeSource: UiLocaleSource) {
  source = localeSource;
}

export const subscribeUiLocale = (listener: () => void) =>
  source?.subscribe(listener) ?? (() => {});
export const getUiLocale = () => source?.getLocale() ?? "zh-CN";

export function uiText(chinese: string, english: string) {
  return translate(getUiLocale(), chinese, english);
}
