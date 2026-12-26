import { uiText } from "@lumo/ui/locale";

export function t(chinese: string, english: string, ...values: unknown[]) {
  const text = uiText(chinese, english);
  return values.length
    ? text.replace(/\{(\d+)\}/g, (match, index) =>
        Number(index) < values.length ? String(values[Number(index)]) : match,
      )
    : text;
}
