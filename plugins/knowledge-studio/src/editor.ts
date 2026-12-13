import { mountDocumentEditor } from "@lumo/document-editor";
import { marked } from "marked";
import DOMPurify from "dompurify";
// Kept for sanitizing imported legacy Markdown; rich notes use the shared editor.
export function renderMarkdown(text) {
  return DOMPurify.sanitize(marked.parse(text, { gfm: true, breaks: false, async: false }), {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["img", "iframe", "style", "form", "input", "button", "video", "audio"],
    FORBID_ATTR: ["style", "target"],
  });
}
export function createMarkdownEditor({ parent, value, document, onChange, onSave }: any) {
  return mountDocumentEditor({
    parent,
    value,
    document,
    onSave,
    label: "笔记正文",
    onChange: (value) => onChange(value.markdown, value.document),
  });
}
