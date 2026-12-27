import { emptyImage } from "./empty-art.ts";
import { uiText } from "./locale-source.ts";
export { emptyImage };
const escape = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] || char,
  );
const icons = {
  book: '<path d="M12 5c-3-2-6-2-10-1v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-4-1-7-1-10 1Zm0 0v15"/>',
  note: '<path d="M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6V3ZM3 7h5M3 12h5M3 17h5M11 8h5M11 12h5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
};
/** Safe markup for template-based plugins. Action IDs are escaped, never evaluated. */
export function emptyMarkup({
  title = uiText("暂无内容", "No content yet"),
  description = "",
  size = "default",
  action,
  icon,
}: {
  title?: string;
  description?: string;
  size?: "default" | "compact";
  icon?: "book" | "note" | "search";
  action?: { id: string; label: string };
} = {}) {
  const art =
    icon && Object.hasOwn(icons, icon)
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${icons[icon]}</svg>`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16l2 10v6H2v-6L4 4ZM2 14h6l2 3h4l2-3h6"/></svg>`;
  return `<div class="lumo-empty${size === "compact" ? " lumo-empty--compact" : ""}"><div class="lumo-empty-art" aria-hidden="true">${art}</div><div class="lumo-empty-title">${escape(title)}</div>${description ? `<div class="lumo-empty-description">${escape(description)}</div>` : ""}${action ? `<div class="lumo-empty-actions"><button type="button" class="lumo-button primary" id="${escape(action.id)}">${escape(action.label)}</button></div>` : ""}</div>`;
}
