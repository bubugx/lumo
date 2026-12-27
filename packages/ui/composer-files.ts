import { uiText } from "./locale-source.ts";
/** The same attachment limits as the conversation composer. */
export const composerFileLimits = { count: 12, file: 20 * 1024 * 1024, total: 50 * 1024 * 1024 };

export type ComposerFile = {
  id: string;
  name: string;
  size: number;
  mime: string;
  data: string;
  preview?: string;
};
export type ComposerWireFile = Pick<ComposerFile, "name" | "data">;

/** Keep recent attachment context within the transport budget as a conversation grows. */
export function composerFileHistory<T extends { files?: ComposerFile[] }>(
  history: T[],
  current: ComposerFile[],
): T[] {
  let count = current.length;
  let total = current.reduce((size, file) => size + file.size, 0);
  return [...history]
    .reverse()
    .map((turn) => {
      const files = [...(turn.files || [])]
        .reverse()
        .filter((file) => {
          if (count >= composerFileLimits.count || total + file.size > composerFileLimits.total)
            return false;
          count++;
          total += file.size;
          return true;
        })
        .reverse();
      return { ...turn, files };
    })
    .reverse();
}

export function validateComposerFiles(files: { size: number }[]) {
  if (files.some((file) => file.size > composerFileLimits.file))
    throw Error(uiText("单个附件不能超过 20 MB", "Each attachment must be 20 MB or smaller."));
  if (
    files.length > composerFileLimits.count ||
    files.reduce((total, file) => total + file.size, 0) > composerFileLimits.total
  )
    throw Error(
      uiText(
        "每次最多 12 个附件，总大小不能超过 50 MB",
        "Attach up to 12 files, with a combined size of 50 MB or less.",
      ),
    );
}

/** Validate untrusted plugin input before forwarding bytes to the native host. */
export function composerWireFiles(value: unknown): ComposerWireFile[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > composerFileLimits.count)
    throw Error(uiText("每次最多 12 个附件", "Attach up to 12 files."));
  const files = value.map((file) => {
    if (
      !file ||
      typeof file.name !== "string" ||
      !file.name.trim() ||
      file.name.length > 200 ||
      typeof file.data !== "string" ||
      file.data.length > Math.ceil(composerFileLimits.file / 3) * 4 ||
      file.data.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(file.data)
    )
      throw Error(uiText("附件内容无效", "The attachment is invalid."));
    return { name: file.name, data: file.data };
  });
  validateComposerFiles(
    files.map((file) => ({
      size:
        (file.data.length / 4) * 3 -
        (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0),
    })),
  );
  return files;
}

export async function readComposerFile(file: File): Promise<ComposerFile> {
  validateComposerFiles([file]);
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () =>
      reject(Error(uiText(`无法读取文件：${file.name}`, `Could not read ${file.name}`)));
    reader.readAsDataURL(file);
  });
  return {
    id: crypto.randomUUID(),
    name: file.name,
    size: file.size,
    mime: file.type,
    data: url.slice(url.indexOf(",") + 1),
    preview: /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? url : undefined,
  };
}
