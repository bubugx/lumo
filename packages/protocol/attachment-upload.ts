import type { MobileAttachment } from "./remote-types";

type Request = <T>(method: string, args: Record<string, unknown>) => Promise<T>;

export async function uploadAttachment(
  request: Request,
  file: { name: string; size: number; data: string },
  progress?: (received: number, total: number) => void,
): Promise<MobileAttachment> {
  const uploadId = crypto.randomUUID();
  progress?.(0, file.size);
  let upload: { id: string; chunkSize?: number; resumable?: boolean };
  try {
    upload = await request("upload_begin", { name: file.name, size: file.size, uploadId });
  } catch (error) {
    // The receiver may have accepted begin before its acknowledgement was lost.
    // New hosts use this client ID; old hosts can ignore the optional field.
    void request("upload_remove", { uploadId }).catch(() => {});
    throw error;
  }
  const chunkSize = upload.chunkSize === 524288 ? 524288 : 262144;
  const retry = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await request<T>(method, args);
      } catch (error) {
        if (
          !upload.resumable ||
          attempt >= 2 ||
          !(error instanceof Error) ||
          !/连接已断开|暂时离线|响应超时|等待桌面确认|连接不可用|暂时无法连接|网络/.test(
            error.message,
          )
        )
          throw error;
      }
    }
  };
  try {
    let received = 0;
    for (let cursor = 0; cursor < file.data.length; cursor += chunkSize) {
      const result = await retry<{ received: number }>("upload_chunk", {
        uploadId: upload.id,
        offset: received,
        data: file.data.slice(cursor, cursor + chunkSize),
      });
      const expected = Math.min(file.size, ((cursor + chunkSize) / 4) * 3);
      if (result.received !== expected) throw Error("附件传输进度不一致，请重新选择文件");
      received = result.received;
      progress?.(received, file.size);
    }
    return await retry<MobileAttachment>("upload_finish", { uploadId: upload.id });
  } catch (error) {
    void request("upload_remove", { uploadId: upload.id }).catch(() => {});
    throw error;
  }
}
