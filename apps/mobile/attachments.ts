import { localize } from "./mobile-copy";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { Platform } from "react-native";
import { connection, type MobileAttachment } from "./connection";
import { uploadAttachment } from "@lumo/protocol/attachment-upload";

export async function pickAttachments(
  existing: MobileAttachment[],
  onFile: (file: MobileAttachment) => void,
  progress: (value: string) => void,
  background = false,
) {
  const deviceId = connection.state.activeDeviceId;
  if (!deviceId) throw Error(localize("请先选择电脑", "Choose a computer first"));
  const request = async <T>(method: string, args: Record<string, unknown>): Promise<T> => {
    if (connection.snapshotFor(deviceId)?.status !== "connected") {
      progress(
        localize(
          "连接中断，正在恢复附件上传…",
          "Connection interrupted. Restoring attachment upload…",
        ),
      );
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer);
          unsubscribe();
          if (error) reject(error);
          else resolve();
        };
        const check = () => {
          const state = connection.snapshotFor(deviceId);
          if (!state || state.authorization === "revoked")
            finish(
              Error(
                localize(
                  "电脑授权已失效，请重新连接后选择文件",
                  "Computer authorization expired. Reconnect before choosing a file.",
                ),
              ),
            );
          else if (state.status === "connected") finish();
        };
        const timer = setTimeout(
          () =>
            finish(
              Error(
                localize(
                  "附件上传连接未恢复，请稍后重新选择文件",
                  "The upload connection has yet to recover. Choose the file again in a moment.",
                ),
              ),
            ),
          20000,
        );
        const unsubscribe = connection.subscribe(check);
        check();
      });
    }
    return connection.requestToDevice<T>(deviceId, background ? "native_" + method : method, args);
  };
  const selection = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
    base64: false,
  });
  if (selection.canceled) return;
  try {
    const sizes = selection.assets.map(
      (asset) =>
        asset.size ?? (Platform.OS === "web" ? asset.file?.size : new File(asset.uri).size) ?? 0,
    );
    if (sizes.some((size) => size > 20 * 1024 * 1024))
      throw new Error(
        localize("单个附件不能超过 20 MB", "Each attachment must be 20 MB or smaller"),
      );
    if (
      existing.reduce((sum, file) => sum + file.size, 0) + sizes.reduce((a, b) => a + b, 0) >
      50 * 1024 * 1024
    )
      throw new Error(localize("附件总大小不能超过 50 MB", "Attachments must total 50 MB or less"));
    for (const [index, asset] of selection.assets.entries()) {
      progress(localize("准备 {1}…", "Preparing {1}…", asset.name));
      const data =
        Platform.OS === "web"
          ? await new Promise<string>((resolve, reject) => {
              if (!asset.file)
                return reject(
                  new Error(localize("无法读取所选文件", "Could not read the selected file")),
                );
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
              reader.onerror = () =>
                reject(new Error(localize("读取文件失败", "File read failed")));
              reader.readAsDataURL(asset.file);
            })
          : await new File(asset.uri).base64();
      onFile(
        await uploadAttachment(
          request,
          { name: asset.name, size: sizes[index], data },
          (received) =>
            progress(
              `${index + 1}/${selection.assets.length} · ${asset.name} · ${Math.round((received / Math.max(1, sizes[index])) * 100)}%`,
            ),
        ),
      );
    }
  } finally {
    for (const asset of selection.assets) {
      if (Platform.OS === "web") URL.revokeObjectURL(asset.uri);
      else {
        try {
          new File(asset.uri).delete();
        } catch {}
      }
    }
  }
}
