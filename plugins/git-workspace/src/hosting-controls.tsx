import { uiText } from "@lumo/ui/locale";
export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function openWorkspaceBrowser(url: string) {
  void window.lumo.invoke("git.forge.open", { url }).catch(console.error);
}

import { Button as UiButton, Input as UiInput } from "@lumo/ui";
import { Search, X } from "lucide-react";

// Search only explicit display fields; credentials and configuration bodies stay out.
export function matchesSearch(query: string, ...fields: (string | undefined)[]) {
  const words = query.normalize("NFKC").trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const text = fields.filter(Boolean).join(" ").normalize("NFKC").toLocaleLowerCase();
  return words.every((word) => text.includes(word));
}

export function ManagementSearch({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  return (
    <div className="management-search lumo-search-focus">
      <Search size={15} aria-hidden="true" />
      <UiInput
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <UiButton
          className="icon-button"
          aria-label={uiText("清除搜索", "Clear search")}
          onClick={() => onChange("")}
        >
          <X size={14} />
        </UiButton>
      )}
    </div>
  );
}
