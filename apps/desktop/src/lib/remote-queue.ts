import type { Session } from "./types";

export async function manageRemoteQueue(
  session: Session,
  args: Record<string, unknown>,
  actions: {
    edit: (id: string, text: string) => boolean | Promise<boolean>;
    remove: (id: string) => void | Promise<void>;
    send: (id: string) => Promise<void>;
    resume?: () => Promise<void>;
    reorder?: (order: { messageId: string; revision: number }[]) => Promise<void>;
    lease: (id: string, owner: string, editing: boolean) => Promise<unknown>;
  },
) {
  if (args.action === "resume" && actions.resume) {
    await actions.resume();
    return { ok: true };
  }
  if (args.action === "reorder" && actions.reorder) {
    const queued = session.queuedMessages || [];
    const order: { messageId: string; revision: number }[] = Array.isArray(args.order)
      ? args.order
      : [];
    if (
      !order.length ||
      order.length !== queued.length ||
      new Set(order.map((entry) => entry?.messageId)).size !== queued.length ||
      order.some(
        (entry) =>
          !entry ||
          !Number.isSafeInteger(entry.revision) ||
          !queued.some(
            (m) => m.hostQueued && m.id === entry.messageId && m.queueRevision === entry.revision,
          ),
      )
    )
      throw Error("队列已变化，请刷新后重新排序");
    await actions.reorder(order);
    return { ok: true };
  }
  const id = args.messageId;
  if (typeof id !== "string") throw new Error("请选择队列任务");
  const message = session.queuedMessages?.find((m) => m.id === id);
  // Releasing an editor after another device removed its message is harmless.
  if (args.action === "lease" && args.editing === false) {
    if (
      typeof args.owner !== "string" ||
      !args.owner.startsWith("mobile:") ||
      args.owner.length > 120
    )
      throw new Error("编辑标识无效");
    await actions.lease(id, args.owner, false).catch(() => {});
    return { ok: true };
  }
  if (!message?.hostQueued) throw new Error("任务已开始执行或已移除，请刷新队列");
  if (!Number.isSafeInteger(args.revision) || args.revision !== message.queueRevision)
    throw new Error("任务已被更新，请重新打开后编辑");
  switch (args.action) {
    case "read": {
      const text = message.blocks
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      if (text.length > 100000)
        throw new Error("此任务内容较长，请在客户端编辑；手机仍可发送或移除");
      return { ok: true, text };
    }
    case "edit":
      if (
        typeof args.text !== "string" ||
        args.text.length > 100000 ||
        (!args.text.trim() && !message.attachments?.length)
      )
        throw new Error("任务内容应为 1–100000 字，或保留附件");
      if (!(await actions.edit(id, args.text)))
        throw new Error("任务尚未保存，请检查连接或刷新队列");
      break;
    case "remove":
      await actions.remove(id);
      break;
    case "send":
      await actions.send(id);
      break;
    case "lease":
      if (
        args.editing !== true ||
        typeof args.owner !== "string" ||
        !args.owner.startsWith("mobile:") ||
        args.owner.length > 120
      )
        throw new Error("编辑标识无效");
      await actions.lease(id, args.owner, true);
      break;
    default:
      throw new Error("队列操作无效");
  }
  return { ok: true };
}
