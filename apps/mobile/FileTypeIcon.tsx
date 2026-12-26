import {
  fileTypeColors,
  fileTypeKind,
  fileTypeStyles,
  type FileTypeKind,
} from "@lumo/ui/file-type";
import type { ComponentProps } from "react";
import Ionicons from "./MobileIcon";
import { useMobileTheme } from "./mobile-theme";

const glyphs: Partial<Record<FileTypeKind, ComponentProps<typeof Ionicons>["name"]>> = {
  typescript: "code-slash-outline",
  javascript: "logo-javascript",
  code: "code-slash-outline",
  react: "logo-react",
  vue: "logo-vue",
  python: "logo-python",
  html: "code-slash-outline",
  stylesheet: "color-palette-outline",
  json: "code-outline",
  yaml: "code-outline",
  config: "settings-outline",
  git: "git-branch-outline",
  docker: "cube-outline",
  package: "cube-outline",
  lock: "lock-closed-outline",
  readme: "book-outline",
  markdown: "document-text-outline",
  license: "ribbon-outline",
  text: "document-text-outline",
  pdf: "reader-outline",
  document: "document-text-outline",
  slides: "easel-outline",
  spreadsheet: "grid-outline",
  image: "image-outline",
  video: "videocam-outline",
  audio: "musical-notes-outline",
  archive: "archive-outline",
  database: "server-outline",
  terminal: "terminal-outline",
  font: "text-outline",
};

export function FileTypeIcon({ path, size }: { path: string; size: number }) {
  const { scheme } = useMobileTheme();
  const kind = fileTypeKind(path);
  return (
    <Ionicons
      name={glyphs[kind] ?? "document-outline"}
      size={size}
      color={fileTypeColors[fileTypeStyles[kind].tone][scheme]}
      accessible={false}
      aria-hidden
    />
  );
}
