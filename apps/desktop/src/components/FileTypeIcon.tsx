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

const kinds = {
  file: { Icon: File, tone: "muted" },
  folder: { Icon: Folder, tone: "amber" },
  "folder-open": { Icon: FolderOpen, tone: "amber" },
  code: { Icon: FileCode2, tone: "blue" },
  typescript: { label: "TS", tone: "blue" },
  javascript: { label: "JS", tone: "yellow" },
  react: { Icon: Atom, tone: "cyan" },
  vue: { label: "V", tone: "green" },
  python: { label: "Py", tone: "blue" },
  html: { Icon: FileCode2, tone: "orange" },
  stylesheet: { Icon: FileCode2, tone: "purple" },
  json: { Icon: Braces, tone: "amber" },
  yaml: { Icon: Braces, tone: "purple" },
  config: { Icon: FileCog, tone: "muted" },
  git: { Icon: GitBranch, tone: "orange" },
  docker: { Icon: Container, tone: "blue" },
  package: { Icon: Package, tone: "amber" },
  lock: { Icon: LockKeyhole, tone: "purple" },
  readme: { Icon: BookOpen, tone: "cyan" },
  markdown: { Icon: FileText, tone: "blue" },
  license: { Icon: Scale, tone: "amber" },
  text: { Icon: FileText, tone: "muted" },
  pdf: { label: "PDF", tone: "red" },
  document: { label: "W", tone: "blue" },
  slides: { label: "P", tone: "orange" },
  spreadsheet: { Icon: FileSpreadsheet, tone: "green" },
  image: { Icon: FileImage, tone: "purple" },
  video: { Icon: FileVideo, tone: "purple" },
  audio: { Icon: FileAudio, tone: "red" },
  archive: { Icon: FileArchive, tone: "amber" },
  database: { Icon: Database, tone: "cyan" },
  terminal: { Icon: FileTerminal, tone: "green" },
  font: { Icon: Type, tone: "purple" },
} as const;
type Kind = keyof typeof kinds;
const extensions: Record<string, Kind> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "react",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "react",
  vue: "vue",
  py: "python",
  pyw: "python",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "image",
  css: "stylesheet",
  scss: "stylesheet",
  sass: "stylesheet",
  less: "stylesheet",
  json: "json",
  jsonc: "json",
  json5: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "config",
  ini: "config",
  conf: "config",
  cfg: "config",
  properties: "config",
  lock: "lock",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  txt: "text",
  log: "text",
  pdf: "pdf",
  doc: "document",
  docx: "document",
  odt: "document",
  rtf: "document",
  ppt: "slides",
  pptx: "slides",
  odp: "slides",
  xls: "spreadsheet",
  xlsx: "spreadsheet",
  csv: "spreadsheet",
  tsv: "spreadsheet",
  ods: "spreadsheet",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  tiff: "image",
  mp4: "video",
  webm: "video",
  mov: "video",
  mkv: "video",
  avi: "video",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  m4a: "audio",
  flac: "audio",
  aac: "audio",
  zip: "archive",
  tar: "archive",
  gz: "archive",
  tgz: "archive",
  bz2: "archive",
  xz: "archive",
  rar: "archive",
  "7z": "archive",
  sql: "database",
  db: "database",
  sqlite: "database",
  sqlite3: "database",
  sh: "terminal",
  bash: "terminal",
  zsh: "terminal",
  fish: "terminal",
  bat: "terminal",
  cmd: "terminal",
  ps1: "terminal",
  woff: "font",
  woff2: "font",
  ttf: "font",
  otf: "font",
  rs: "code",
  go: "code",
  java: "code",
  kt: "code",
  swift: "code",
  c: "code",
  h: "code",
  cpp: "code",
  hpp: "code",
  cs: "code",
  rb: "code",
  php: "code",
  svelte: "code",
};
const filenames: Record<string, Kind> = {
  "package.json": "package",
  "cargo.toml": "package",
  "go.mod": "package",
  "pyproject.toml": "package",
  "requirements.txt": "package",
  "package-lock.json": "lock",
  "pnpm-lock.yaml": "lock",
  "yarn.lock": "lock",
  "bun.lockb": "lock",
  "go.sum": "lock",
  ".gitignore": "git",
  ".gitattributes": "git",
  ".gitmodules": "git",
  ".gitkeep": "git",
  ".dockerignore": "docker",
  "docker-compose.yml": "docker",
  "docker-compose.yaml": "docker",
  "compose.yml": "docker",
  "compose.yaml": "docker",
  ".editorconfig": "config",
  ".prettierignore": "config",
  ".eslintignore": "config",
  makefile: "terminal",
  justfile: "terminal",
};
function fileKind(path: string): Kind {
  const name = path.split(/[\\/]/).pop()!.toLowerCase();
  if (Object.hasOwn(filenames, name)) return filenames[name];
  if (/^readme(?:\.|$)/.test(name)) return "readme";
  if (/^(?:licen[cs]e|copying)(?:\.|$)/.test(name)) return "license";
  if (/^dockerfile(?:\.|$)/.test(name)) return "docker";
  if (
    /^(?:\.env(?:\.|$)|\.(?:prettier|eslint|babel)rc|(?:tsconfig|jsconfig|vite\.config|vitest\.config|next\.config|eslint\.config|prettier\.config)(?:\.|$))/.test(
      name,
    )
  )
    return "config";
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : "";
  return Object.hasOwn(extensions, extension) ? extensions[extension] : "file";
}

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
  const kind = directory ? (expanded ? "folder-open" : "folder") : fileKind(path);
  const spec = kinds[kind];
  const props = {
    className: `workspace-file-icon file-icon-${spec.tone}${"label" in spec ? " file-icon-badge" : ""}`,
    width: size,
    height: size,
    "aria-hidden": true as const,
    focusable: false as const,
    "data-file-kind": kind,
  };
  if ("label" in spec)
    return (
      <svg {...props} viewBox="0 0 24 24" fill="none">
        <rect x="2" y="2" width="20" height="20" rx="3" fill="currentColor" />
        <text
          x="12"
          y="12.5"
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
  const Icon = spec.Icon;
  return <Icon {...props} strokeWidth={1.8} />;
}
