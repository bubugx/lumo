import { call } from "./bridge";

export interface CodeEditorLocation {
  line: number;
  column: number;
  anchorLine: number;
  anchorColumn: number;
  topLine: number;
  focused: boolean;
}

export type CodeLocationReader = () => CodeEditorLocation | undefined;
export type ExtensionPanel = "extensions" | "search" | "gitlens";

export interface ExtensionEditorState {
  id: string;
  phase: "starting" | "ready" | "unresponsive" | "stopped" | "paused";
  pid?: number;
  active?: string | null;
  dirty?: string[];
  message?: string;
  command?: number | null;
  manager?: boolean;
  search?: boolean;
  stage?: "prepare" | "launch" | "page" | "extensions";
  download?: ExtensionDownload;
  elapsed?: number;
}
export interface ExtensionDownload {
  phase: "download" | "extract" | "ready";
  bytes: number;
  total?: number;
  files?: number;
}

export const extensionPreparationStages = [
  { id: "prepare", label: "准备环境" },
  { id: "launch", label: "启动服务" },
  { id: "page", label: "加载编辑器" },
  { id: "extensions", label: "连接扩展" },
] as const;

export function canApplyExtensionState(
  previous: ExtensionEditorState["phase"],
  next: ExtensionEditorState["phase"],
) {
  if (previous === "stopped" || previous === "paused") return next === previous;
  return next !== "starting" || previous === "starting";
}

export function extensionPreparationMessage(
  stage?: ExtensionEditorState["stage"],
  download?: ExtensionDownload,
) {
  if (stage === "launch") return "正在启动编辑器服务，已下载的环境会直接复用";
  if (stage === "page") return "正在加载编辑器界面";
  if (stage === "extensions") return "正在连接扩展宿主，首次启动可能需要稍等片刻";
  if (download?.phase === "download") {
    const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
    return `正在下载编辑器环境 · ${mb(download.bytes)}${download.total ? ` / ${mb(download.total)}` : ""}`;
  }
  if (download?.phase === "extract")
    return download.files
      ? `正在解压编辑器环境 · 已处理 ${download.files.toLocaleString()} 个文件`
      : "正在校验并解压编辑器环境，完成后将保留供下次使用";
  if (download?.phase === "ready") return "编辑器环境已准备好，正在启动服务";
  return "正在检查本地编辑器环境";
}

const hosts = new Map<string, string>();
export function extensionHostForViewer(viewerId: string) {
  return hosts.get(viewerId);
}
export function registerExtensionHost(viewerId: string, hostId: string) {
  hosts.set(viewerId, hostId);
  return () => {
    if (hosts.get(viewerId) === hostId) hosts.delete(viewerId);
  };
}
export function editorAction<T = unknown>(
  id: string,
  action: string,
  args: Record<string, unknown> = {},
) {
  return call<T>("editor_extensions_action", {
    id: hosts.get(id) || id,
    action,
    args,
  });
}

export function extensionEditorFile(path: string, diff?: boolean) {
  return (
    !diff &&
    !/\.(?:png|jpe?g|gif|webp|avif|bmp|ico|pdf|docx?|xlsx?|pptx?|mp[34]|mov|webm|wav|ogg|zip|gz|tar|vsix)$/i.test(
      path,
    )
  );
}

const preference = "lumo.editor-extensions.enabled";
function enabledProjects(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(preference) || "[]");
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}
export function editorExtensionsEnabled(_cwd: string): boolean {
  try {
    return (
      localStorage.getItem("lumo.editor-extensions.installed") === "true" ||
      enabledProjects().length > 0
    );
  } catch {
    return false;
  }
}
export function setEditorExtensionsEnabled(cwd: string, enabled: boolean) {
  try {
    localStorage.setItem("lumo.editor-extensions.installed", String(enabled));
    const values = new Set(enabledProjects());
    if (enabled) values.add(cwd);
    else values.clear();
    localStorage.setItem(preference, JSON.stringify([...values].slice(-100)));
  } catch {
    /* Preferences must never block opening a file. */
  }
}
