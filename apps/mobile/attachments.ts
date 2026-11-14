import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { Platform } from "react-native";
import { connection, type MobileAttachment } from "./connection";

export async function pickAttachments(
  existing: MobileAttachment[],
  onFile: (file: MobileAttachment) => void,
  progress: (value: string) => void,
) {
  const selection = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
    base64: false,
  });
  if (selection.canceled) return;
  if (existing.length + selection.assets.length > 12)
    throw new Error("每次最多选择 12 个附件");
  const sizes = selection.assets.map(
    (asset) =>
      asset.size ??
      (Platform.OS === "web" ? asset.file?.size : new File(asset.uri).size) ??
      0,
  );
  if (sizes.some((size) => size > 20 * 1024 * 1024))
    throw new Error("单个附件不能超过 20 MB");
  if (
    existing.reduce((sum, file) => sum + file.size, 0) +
      sizes.reduce((a, b) => a + b, 0) >
    50 * 1024 * 1024
  )
    throw new Error("附件总大小不能超过 50 MB");
  for (const [index, asset] of selection.assets.entries()) {
    let uploadId: string | undefined;
    try {
      progress(`准备 ${asset.name}…`);
      const data =
        Platform.OS === "web"
          ? await new Promise<string>((resolve, reject) => {
              if (!asset.file) return reject(new Error("无法读取所选文件"));
              const reader = new FileReader();
              reader.onload = () =>
                resolve(String(reader.result).split(",")[1] || "");
              reader.onerror = () => reject(new Error("读取文件失败"));
              reader.readAsDataURL(asset.file);
            })
          : await new File(asset.uri).base64();
      uploadId = (
        await connection.request<{ id: string }>("upload_begin", {
          name: asset.name,
          size: sizes[index],
        })
      ).id;
      let offset = 0;
      for (let cursor = 0; cursor < data.length; cursor += 262144) {
        const result = await connection.request<{ received: number }>(
          "upload_chunk",
          { uploadId, offset, data: data.slice(cursor, cursor + 262144) },
        );
        offset = result.received;
        progress(
          `${asset.name} · ${Math.round((offset / Math.max(1, sizes[index])) * 100)}%`,
        );
      }
      onFile(
        await connection.request<MobileAttachment>("upload_finish", {
          uploadId,
        }),
      );
    } catch (error) {
      if (uploadId)
        await connection.request("upload_remove", { uploadId }).catch(() => {});
      throw error;
    } finally {
      if (Platform.OS === "web") URL.revokeObjectURL(asset.uri);
      else {
        try {
          new File(asset.uri).delete();
        } catch {}
      }
    }
  }
}
