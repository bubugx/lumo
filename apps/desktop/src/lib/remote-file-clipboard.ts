import { t } from "./i18n";
import { call, uid } from "./bridge";
import { readComputerFile } from "./computer-session-source";

const limit = 128 * 1024 * 1024;
const pageChars = 192 * 1024;
type FilePage = {
  data: string;
  bytes: number;
  revision?: string | null;
  nextOffset: number | null;
};

export async function copyRemoteFileToClipboard(
  deviceId: string,
  sessionId: string,
  path: string,
  readAsset?: () => Promise<{ data: string }>,
) {
  const name = path.split(/[\\/]/).pop();
  if (!name || name === "." || name === "..")
    throw Error(t("文件名无效", "The file name is invalid."));
  const transferId = uid();
  const send = (request: Record<string, unknown>) =>
    call<void>("copy_remote_file_to_clipboard", { request: { transferId, ...request } });
  let offset = 0;
  let size: number | undefined;
  let revision: string | null | undefined;
  let staging = false;
  async function stage(data: string, total: number, nextOffset: number | null) {
    if (!Number.isSafeInteger(total) || total < 0 || total > limit)
      throw Error(
        t(
          "文件超过远程取回上限，请在执行电脑处理。",
          "This file is too large to retrieve remotely. Open it on the host computer.",
        ),
      );
    if (typeof data !== "string" || data.length > pageChars)
      throw Error(
        t("文件传输未完成，请重新复制。", "File transfer was interrupted. Copy the file again."),
      );
    const length = atob(data).length;
    const end = offset + length;
    if (
      end > total ||
      (nextOffset === null ? end !== total : nextOffset !== end || end <= offset || end >= total)
    )
      throw Error(
        t("文件传输未完成，请重新复制。", "File transfer was interrupted. Copy the file again."),
      );
    staging = true;
    await send({ name, size: total, offset, data, complete: nextOffset === null });
    offset = end;
  }
  try {
    if (readAsset) {
      const { data } = await readAsset();
      if (typeof data !== "string" || data.length > Math.ceil(limit / 3) * 4)
        throw Error(
          t(
            "文件超过远程取回上限，请在执行电脑处理。",
            "This file is too large to retrieve remotely. Open it on the host computer.",
          ),
        );
      const total = (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
      for (let start = 0; ; start += pageChars) {
        const page = data.slice(start, start + pageChars);
        const more = start + pageChars < data.length;
        await stage(page, total, more ? offset + (page.length / 4) * 3 : null);
        if (!more) return;
      }
    }
    for (;;) {
      const page = await readComputerFile<FilePage>(deviceId, sessionId, "read_preview_page", {
        path,
        offset,
        text: false,
      });
      if (size !== undefined && (size !== page.bytes || revision !== page.revision))
        throw Error(t("文件已变化，请重新复制。", "The file changed. Copy it again."));
      size = page.bytes;
      revision = page.revision;
      await stage(page.data, size, page.nextOffset);
      if (page.nextOffset === null) return;
    }
  } catch (error) {
    if (staging) await send({ cancel: true }).catch(() => {});
    throw error;
  }
}
