import { fileTypeColors, fileTypeKind, fileTypeStyles } from "@lumo/ui/file-type";
import type { CSSProperties } from "react";
import {
  Atom,
  BookOpen,
  Braces,
  Container,
  Database,
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileCog,
  FileImage,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  GitBranch,
  LockKeyhole,
  Package,
  Scale,
  Type,
} from "lucide-react";
import "../file-type-icon.less";

const fileGlyphs = {
  file: File,
  folder: Folder,
  "folder-open": FolderOpen,
  code: FileCode2,
  react: Atom,
  html: FileCode2,
  stylesheet: FileCode2,
  json: Braces,
  yaml: Braces,
  config: FileCog,
  git: GitBranch,
  docker: Container,
  package: Package,
  lock: LockKeyhole,
  readme: BookOpen,
  markdown: FileText,
  license: Scale,
  text: FileText,
  spreadsheet: FileSpreadsheet,
  image: FileImage,
  video: FileVideo,
  audio: FileAudio,
  archive: FileArchive,
  database: Database,
  terminal: FileTerminal,
  font: Type,
} as const;

export function FileTypeIcon({
  path,
  directory = false,
  expanded = false,
  size = 16,
}: {
  path: string;
  directory?: boolean;
  expanded?: boolean;
  size?: number;
}) {
  const kind = directory ? (expanded ? "folder-open" : "folder") : fileTypeKind(path);
  const spec = fileTypeStyles[kind];
  const colors = fileTypeColors[spec.tone];
  const props = {
    className: `workspace-file-icon file-icon-${spec.tone}${"label" in spec ? " file-icon-badge" : ""}`,
    width: size,
    height: size,
    "aria-hidden": true as const,
    focusable: false as const,
    "data-file-kind": kind,
    "data-share-exclude": "",
    style: {
      "--file-icon-light": spec.tone === "muted" ? "var(--muted)" : colors.light,
      "--file-icon-dark":
        spec.tone === "muted" ? "var(--muted)" : "label" in spec ? colors.light : colors.dark,
    } as CSSProperties,
  };
  if ("label" in spec)
    return (
      <svg {...props} viewBox="0 0 24 24" fill="none">
        <rect x="2" y="2" width="20" height="20" rx="3" fill="currentColor" />
        <text
          x="12"
          y="11"
          textAnchor="middle"
          dominantBaseline="central"
          fill={spec.tone === "yellow" ? "#302800" : "#fff"}
          fontFamily="-apple-system, BlinkMacSystemFont, sans-serif"
          fontSize={spec.label.length > 2 ? 7 : 11}
          fontWeight="750"
        >
          {spec.label}
        </text>
      </svg>
    );
  const Icon = fileGlyphs[kind as keyof typeof fileGlyphs];
  return <Icon {...props} strokeWidth={1.8} />;
}
