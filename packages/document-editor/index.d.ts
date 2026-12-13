import type { Editor, EditorOptions, JSONContent, Extensions } from "@tiptap/core";
import type { ReactElement, ReactNode } from "react";
export interface DocumentRole {
  id: string;
  name: string;
}
export function useDocumentEditor(
  options?: Partial<EditorOptions> & {
    contentType?: "json" | "markdown" | "html";
    label?: string;
    placeholder?: string;
    extensions?: Extensions;
  },
): Editor | null;
export function DocumentEditor(props: {
  editor: Editor | null;
  roles?: DocumentRole[];
  assist?: boolean;
  onSave?: () => void;
  label?: string;
  contextTitle?: string;
  onMention?: (roleId: string) => void;
  toolbarContainer?: HTMLElement | null;
}): ReactElement;
export function DocumentSelectionPopover(props: {
  editor: Editor | null;
  range: { from: number; to: number } | null;
  composing?: boolean;
  onClose?: () => void;
  children: ReactNode;
}): ReactElement | null;
export function RoleInput(props: {
  value: string;
  onChange: (value: string) => void;
  roles?: DocumentRole[];
  label?: string;
  id?: string;
  "aria-label"?: string;
  placeholder?: string;
  maxLength?: number;
}): ReactElement;
export function mountDocumentEditor(options: {
  parent: HTMLElement;
  document?: JSONContent;
  value?: string;
  label?: string;
  contextTitle?: string;
  onSave?: () => void;
  onChange?: (value: { document: JSONContent; text: string; markdown: string }) => void;
}): { getDocument(): JSONContent | undefined; getValue(): string; focus(): void; destroy(): void };
export function plainText(node: JSONContent): string;
export function safeUrl(value: string, media?: boolean): string | null;
export function emptyDocument(): JSONContent;
export function moveDocumentBlock(doc: JSONContent, from: number, to: number): JSONContent;
export function moveBlock(editor: Editor, from: number, to: number): void;
export function documentIndex(doc: Editor["state"]["doc"]): { text: string; positions: number[] };
export function selectedAnchor(
  doc: Editor["state"]["doc"],
  from: number,
  to: number,
): { from: number; to: number; quote: string } | null;
