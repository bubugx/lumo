import { open } from "@tauri-apps/plugin-dialog";
import type { ComposerFile } from "@lumo/ui/composer-files";
import { call } from "./bridge";
import type { Attachment } from "./types";

/** Native drops contain local paths; only imported bytes cross the remote connection. */
export async function readLocalComposerFile(path: string): Promise<ComposerFile> {
  const entry = await call<{ path: string; directory: boolean }>("inspect_attachment_path", {
    path,
  });
  if (entry.directory) throw Error("远程会话请拖入文件；本机文件夹不能作为远程目录引用");
  const file = await call<Attachment>("import_attachment_path", { path: entry.path });
  const { data } = await call<{ data: string }>("read_preview_asset", { cwd: "", path: file.path });
  return {
    ...file,
    data,
    preview: /^image\/(png|jpeg|gif|webp)$/.test(file.mime)
      ? `data:${file.mime};base64,${data}`
      : file.preview,
  };
}

export async function pickLocalComposerFiles(): Promise<string[] | null> {
  const paths = await open({ title: "添加文件或图片", multiple: true, directory: false });
  return paths ? (Array.isArray(paths) ? paths : [paths]) : null;
}
