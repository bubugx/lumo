import { computerReference } from "./computer-identity";
import { openComputerSession, useComputerWorkspace } from "./computer-workspace";
import { defaultUrlTransform } from "react-markdown";
import { create } from "zustand";
import { useHub } from "./store";
import { isDesignArtifact, usePluginArtifact } from "./plugin-artifact";
import { resolvePluginSurface } from "./plugin-surfaces";
import { canFocusTool } from "./tool-navigation";
import { call, errorText } from "./bridge";
import { previewTaskArtifact } from "./task-artifact-preview";
import { messageArtifacts } from "./message-artifacts";
import type { FileTab } from "./tool-dock";

export async function openConversationImageInSystem(
  sessionId: string,
  source: { kind: "attachment"; attachmentId: string } | { kind: "tool"; path: string },
) {
  const open = () => call("open_conversation_image_in_system", { sessionId, source });
  try {
    await open();
  } catch (error) {
    if (!["此来源不属于当前会话", "会话不存在"].includes(errorText(error))) throw error;
    await useHub.getState().save();
    await open();
  }
}

export async function openChatImagePreview(sessionId: string, attachmentId: string) {
  const open = () =>
    call<{ id: string; url: string }>("open_chat_image_preview", { sessionId, attachmentId });
  try {
    return await open();
  } catch (error) {
    const message = errorText(error);
    if (message !== "此来源不属于当前会话" && message !== "会话不存在") throw error;
    // Newly sent images can be clicked before the conversation save finishes.
    await useHub.getState().save();
    return open();
  }
}

export const useFileRequest = create<{
  path: string;
  sessionId: string;
  revision: number;
  diff: boolean;
  diffRunId?: string;
  artifactMessageId?: string;
  foreground: boolean;
}>(() => ({ path: "", sessionId: "", revision: 0, diff: false, foreground: false }));

export interface CheckpointFilePreview {
  path: string;
  before?: string | null;
  after?: string | null;
  binary: boolean;
  reason?: string | null;
}
export function artifactPath(href: string): string | null {
  if (!href || /^(https?:|mailto:|#|javascript:|data:)/i.test(href)) return null;
  try {
    const path = href.startsWith("file:") ? new URL(href).pathname : href;
    if (/^[a-z]+:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
    return decodeURIComponent(path).replace(/(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/, "");
  } catch {
    return null;
  }
}
export function openArtifact(
  path: string,
  diff = false,
  sessionId = useHub.getState().activeSession,
  source: "user" | "agent" = "user",
  diffRunId?: string,
  artifactMessageId?: string,
) {
  const hub = useHub.getState();
  const remote = computerReference(sessionId);
  if (remote) {
    const active = useComputerWorkspace.getState().active;
    const foreground =
      source === "user" || (active?.deviceId === remote.deviceId && active.sessionId === remote.id);
    if (foreground && (active?.deviceId !== remote.deviceId || active.sessionId !== remote.id))
      openComputerSession(remote.deviceId, remote.id);
    useFileRequest.setState((request) => ({
      path,
      sessionId,
      revision: request.revision + 1,
      diff,
      diffRunId,
      artifactMessageId,
      foreground,
    }));
    if (foreground)
      hub.update({ tool: "files", page: "workbench", pluginId: "", pluginSurface: "" });
    return;
  }
  if (
    source === "user" &&
    hub.page === "inbox" &&
    previewTaskArtifact({ sessionId, path, diff, runId: diffRunId })
  )
    return;
  const foreground = canFocusTool(sessionId, source);
  if (!diff && isDesignArtifact(path)) {
    if (sessionId !== hub.activeSession) return;
    const plugin = hub.plugins.find((p) => p.id === "lumo.figma");
    const surface = plugin && resolvePluginSurface(plugin, "tool");
    if (!plugin || !surface) {
      hub.notify("请先安装并启用 Design 设计稿插件，再打开此设计稿");
      return;
    }
    usePluginArtifact.setState((s) => ({
      pluginId: plugin.id,
      sessionId,
      path,
      revision: s.revision + 1,
    }));
    if (foreground)
      hub.update({
        tool: "files",
        page: "workbench",
        pluginId: plugin.id,
        pluginSurface: surface,
      });
    return;
  }
  useFileRequest.setState((s) => ({
    path,
    sessionId,
    revision: s.revision + 1,
    diff,
    diffRunId,
    artifactMessageId: !diff
      ? artifactMessageId ||
        hub.sessions
          ?.find((s) => s.id === sessionId)
          ?.messages.slice()
          .reverse()
          .find(
            (m) =>
              m.role === "assistant" &&
              messageArtifacts(m).some(
                (file) => file.path === path.replaceAll("\\", "/").replace(/^\.\//, ""),
              ),
          )?.id
      : undefined,
    foreground,
  }));
  if (!foreground) return;
  hub.update({
    tool: "files",
    page: "workbench",
    pluginId: "",
    pluginSurface: "",
  });
}
export function previewKind(path: string) {
  const extension = path.split(".").pop()?.toLowerCase() || "";
  if (["md", "mdx", "markdown"].includes(extension)) return "markdown";
  if (extension === "pdf") return "pdf";
  if (extension === "pptx") return "pptx";
  if (extension === "docx") return "docx";
  if (extension === "xlsx") return "xlsx";
  if (extension === "csv" || extension === "tsv") return extension;
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(extension))
    return "image";
  if (["html", "htm"].includes(extension)) return "html";
  if (["mp4", "webm", "mov"].includes(extension)) return "video";
  if (["mp3", "wav", "ogg", "m4a"].includes(extension)) return "audio";
  if (
    [
      "ppt",
      "doc",
      "xls",
      "odp",
      "odt",
      "ods",
      "rtf",
      "docm",
      "pptm",
      "xlsm",
      "xlsb",
      "zip",
      "exe",
      "dmg",
      "woff",
      "ttf",
    ].includes(extension)
  )
    return "unsupported";
  return "code";
}

export function isDelimitedSpreadsheet(
  kind: ReturnType<typeof previewKind>,
): kind is "csv" | "tsv" {
  return kind === "csv" || kind === "tsv";
}

export function artifactUrlTransform(url: string) {
  return artifactPath(url) ? url : defaultUrlTransform(url);
}

export function initialFileView(
  path: string,
  diff = false,
  preferred?: FileTab["view"],
): NonNullable<FileTab["view"]> {
  const kind = previewKind(path);
  if (preferred) return preferred === "preview" && kind === "code" ? "code" : preferred;
  if (diff) return "diff";
  return ["code", "markdown", "html"].includes(kind) ? "code" : "preview";
}
