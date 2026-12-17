import { computerReference } from "./computer-identity";
import { appendComputerDraft } from "./computer-conversation";
import { call } from "./bridge";
import type { PluginDraft } from "./plugin-composer";
import { useHub } from "./store";
import type { Attachment } from "./types";
import { isTaskPreviewSession } from "./task-artifact-preview";

export function imageBlobData(image: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error || Error("无法读取图片"));
    reader.readAsDataURL(image);
  });
}

export async function attachVisualAnnotation(
  sessionId: string,
  name: string,
  image: Blob,
  text = "",
) {
  const remote = computerReference(sessionId);
  if (remote) {
    const data = await imageBlobData(image);
    appendComputerDraft(remote.deviceId, remote.id, text, [
      {
        id: crypto.randomUUID(),
        name,
        size: image.size,
        mime: image.type || "image/png",
        data,
        preview: `data:${image.type || "image/png"};base64,${data}`,
      },
    ]);
    return;
  }
  const checkSession = () => {
    const state = useHub.getState();
    if (
      !sessionId ||
      (state.activeSession !== sessionId &&
        !(state.page === "inbox" && isTaskPreviewSession(sessionId))) ||
      !state.sessions.some((session) => session.id === sessionId && !session.archivedAt)
    )
      throw Error("请在目标会话中重新打开圈画");
    return state;
  };
  checkSession();
  const data = await imageBlobData(image);
  checkSession();
  const attachment = await call<Attachment>("import_attachment", { sessionId, name, data });
  const state = checkSession();
  if (!(state.page === "inbox" && isTaskPreviewSession(sessionId)))
    state.update({ page: "workbench" });
  const draft: PluginDraft = { text, mode: "append", sessionId, attachments: [attachment] };
  window.dispatchEvent(new CustomEvent("lumo:compose", { detail: draft }));
}
