import { useHub } from "./store";
import { leaveComputerSession } from "./computer-workspace";
import { LUMO_MENTION } from "./lumo-guide";

function ensureLumoSession() {
  const hub = useHub.getState();
  const saved = hub.sessions.find((item) => item.kind === "lumo");
  if (saved) {
    if (saved.archivedAt) hub.archiveSession(saved.id, false);
    return saved;
  }
  const session = hub.newSession("single", "", { kind: "lumo", activate: false });
  if (!session) throw new Error("暂时无法创建 Lumo 管家会话");
  return session;
}

export function openLumo() {
  leaveComputerSession();
  const session = ensureLumoSession();
  useHub.getState().update({
    activeSession: session.id,
    activeWorkspace: "",
    page: "workbench",
  });
}

export async function sendLumoMessage(text: string, messageId: string) {
  if (!text.trim()) throw new Error("请输入要交给 Lumo 管家的内容");
  const session = ensureLumoSession();
  const receipt = { sessionId: session.id, messageId };
  const received =
    session.messages.some(
      (item) => item.id === messageId && item.role === "user" && item.status !== "error",
    ) ||
    session.queuedMessages?.some(
      (item) => item.id === messageId && item.hostQueued && !item.queuePending,
    );
  if (received) return receipt;

  // send() also waits for execution on direct turns. The overlay can observe
  // the matching message as soon as the conversation accepts it.
  return new Promise<typeof receipt>((resolve, reject) => {
    let accepted = false;
    let settled = false;
    const accept = () => {
      if (settled) return;
      accepted = true;
      settled = true;
      resolve(receipt);
    };
    void useHub
      .getState()
      .send(text, [], {
        sessionId: receipt.sessionId,
        clientMessageId: receipt.messageId,
        mentionIds: [LUMO_MENTION],
        onAccepted: accept,
      })
      .then(
        () => {
          if (!accepted && !settled) {
            settled = true;
            reject(new Error("Lumo 管家未接收这条消息，请重试"));
          }
        },
        (error) => {
          if (!settled) {
            settled = true;
            reject(error);
          }
        },
      );
  });
}
