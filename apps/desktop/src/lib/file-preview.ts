import { defaultUrlTransform } from "react-markdown";
import { create } from "zustand";
import { useHub } from "./store";
import { isDesignArtifact, usePluginArtifact } from "./plugin-artifact";
import { resolvePluginSurface } from "./plugin-surfaces";
import { canFocusTool } from "./tool-navigation";

export const useFileRequest = create<{
  path: string;
  sessionId: string;
  revision: number;
  diff: boolean;
  foreground: boolean;
}>(() => ({ path: "", sessionId: "", revision: 0, diff: false, foreground: false }));
export function artifactPath(href: string): string | null {
  if (!href || /^(https?:|mailto:|#|javascript:|data:)/i.test(href))
    return null;
  try {
    const path = href.startsWith("file:") ? new URL(href).pathname : href;
    if (/^[a-z]+:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
    return decodeURIComponent(path).replace(
      /(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/,
      "",
    );
  } catch {
    return null;
  }
}
export function openArtifact(
  path: string,
  diff = false,
  sessionId = useHub.getState().activeSession,
  source: "user" | "agent" = "user",
) {
  const hub = useHub.getState();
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
    if (foreground) hub.update({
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
  if (
    ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(
      extension,
    )
  )
    return "image";
  if (["html", "htm"].includes(extension)) return "html";
  if (["mp4", "webm", "mov"].includes(extension)) return "video";
  if (["mp3", "wav", "ogg", "m4a"].includes(extension)) return "audio";
  if (
    ["ppt", "doc", "xls", "zip", "exe", "dmg", "woff", "ttf"].includes(
      extension,
    )
  )
    return "unsupported";
  return "code";
}

export function artifactUrlTransform(url: string) {
  return artifactPath(url) ? url : defaultUrlTransform(url);
}
