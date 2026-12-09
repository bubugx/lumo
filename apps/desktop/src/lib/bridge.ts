import { invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { diagnostic } from "./diagnostics";
import { encodeSnapshot } from "./snapshot-encoding";
export const desktop = isTauri();
const quietCommands = new Set([
  "client_log",
  "collect_client_logs",
  "plugin_surface_send",
  "plugin_surface_layout",
  "plugin_tool_pending",
  "notification_control_pending",
  "notification_control_status",
]);
export async function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (desktop) {
    const started = performance.now();
    try {
      const value =
        command === "load_state"
          ? await invoke<ArrayBuffer | number[]>("load_state_fast", {
              ...args,
              gzip: typeof DecompressionStream === "function",
            }).then(decodeWorkspaceSnapshot<T>)
          : command === "archive_transcript_message"
            ? await invoke<T>(command, await encodeSnapshot(args?.message))
          : command === "save_state"
            ? await invoke<T>("save_state_fast", await encodeSnapshot(args?.snapshot, true))
            : command === "host_prepare_single_fast"
              ? await invoke<T>(command, await encodeSnapshot(args?.input))
              : await invoke<T>(command, args);
      if (
        !quietCommands.has(command) &&
        !(command === "plugin_tool_runtime" && args?.action === "claim")
      )
        diagnostic("native_ok", command, performance.now() - started);
      return value;
    } catch (error) {
      if (command !== "client_log")
        diagnostic("native_error", command, performance.now() - started);
      throw error;
    }
  }
  if (command === "load_state")
    return JSON.parse(localStorage.getItem("lumo-preview") || "null") as T;
  if (command === "save_state") {
    localStorage.setItem("lumo-preview", JSON.stringify(args?.snapshot));
    return undefined as T;
  }
  if (command === "detect_agents")
    return (args?.agents as { id: string }[]).map((a) => ({
      id: a.id,
      installed: false,
    })) as T;
  if (command === "library_directory") return "" as T;
  throw new Error(
    "请在 Lumo 桌面应用中使用此功能。浏览器预览不会执行本机命令。",
  );
}

function decodeWorkspaceSnapshot<T>(bytes: ArrayBuffer | number[]): Promise<T> {
  const buffer = Array.isArray(bytes) ? Uint8Array.from(bytes).buffer : bytes;
  const response = new Response(buffer);
  const prefix = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 2));
  if (prefix[0] === 0x1f && prefix[1] === 0x8b && response.body) {
    return new Response(
      response.body.pipeThrough(new DecompressionStream("gzip")),
    ).json() as Promise<T>;
  }
  return response.json() as Promise<T>;
}

export async function chooseDirectory(
  title = "选择工作区",
): Promise<string | null> {
  if (!desktop) throw new Error("请在桌面应用中选择本地目录");
  return (await open({ title, directory: true, multiple: false })) as
    string | null;
}
export async function chooseFile(): Promise<string | null> {
  if (!desktop) throw new Error("请在桌面应用中选择本地文件");
  return (await open({
    title: "选择任务文件",
    directory: false,
    multiple: false,
  })) as string | null;
}
export const uid = () => crypto.randomUUID();
export function errorText(error: unknown) {
  return error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : JSON.stringify(error);
}
export function formatTime(ms: number) {
  return new Date(ms).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}
