import { getUiLocale, uiText } from "@lumo/ui/locale";
export { useUiLocale as useLocale } from "@lumo/ui/locale";

let workerLocale: "zh-CN" | "en" | undefined;

export function setWorkerLocale(value: unknown) {
  workerLocale = value === "en" ? "en" : "zh-CN";
}

export function getLocale() {
  return workerLocale ?? getUiLocale();
}

export function t(chinese: string, english: string, ...values: unknown[]) {
  if (workerLocale === undefined) return uiText(chinese, english, ...values);
  const text = getLocale() === "zh-CN" ? chinese : english;
  return values.length
    ? text.replace(/\{(\d+)\}/g, (match, index) =>
        Number(index) < values.length ? String(values[Number(index)]) : match,
      )
    : text;
}
