import type { Session } from "./types";
import type { QueueEditBase, QueueEditSource } from "./host-queue";
import { messageBody } from "./text-references";

export async function manageRemoteQueue(
  session: Session,
  args: Record<string, unknown>,
  actions: {
    read: (id: string) => Promise<QueueEditSource | null>;
    edit: (id: string, text: string, base: QueueEditBase) => boolean | Promise<boolean>;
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
  if (args.action === "lease") {
    if (
      typeof args.editing !== "boolean" ||
      typeof args.owner !== "string" ||
      !args.owner.startsWith("mobile:") ||
      args.owner.length > 120
    )
      throw new Error("编辑标识无效");
    const lease = actions.lease(id, args.owner, args.editing);
    if (args.editing) await lease;
    else await lease.catch(() => {});
    return { ok: true };
  }
  if (args.action === "read" || args.action === "edit") {
    const source = await actions.read(id);
    if (!source) throw new Error("任务已开始执行或已移除，请刷新队列");
    const { entry, contentVersion } = source;
    if (entry.message.pluginPush) throw new Error("插件事件保留原始内容，可以从队列移除");
    if (args.action === "read") {
      const text = messageBody(entry.message);
      if (text.length > 100000)
        throw new Error("此任务内容较长，请在客户端编辑；手机仍可发送或移除");
      return { ok: true, text, revision: entry.revision, contentVersion };
    }
    const revision = args.revision;
    const version = args.contentVersion;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
      throw new Error("任务编辑版本无效，请重新打开任务");
    if (version === undefined ? revision !== entry.revision : version !== contentVersion)
      throw new Error("任务正文已被更新，请核对最新内容后再编辑");
    if (
      typeof args.text !== "string" ||
      args.text.length > 100000 ||
      (!args.text.trim() && !entry.message.attachments?.length)
    )
      throw new Error("任务内容应为 1–100000 字，或保留附件");
    if (
      !(await actions.edit(id, args.text, {
        message: {
          ...entry.message,
          hostQueued: true,
          queuePreparing: entry.preparing,
          queueRevision: entry.revision,
        },
        revision,
        contentVersion: version === contentVersion ? contentVersion : undefined,
      }))
    )
      throw new Error("任务尚未保存，请检查连接或刷新队列");
    return { ok: true };
  }
  const message = session.queuedMessages?.find((m) => m.id === id);
  if (!message?.hostQueued) throw new Error("任务已开始执行或已移除，请刷新队列");
  if (!Number.isSafeInteger(args.revision) || args.revision !== message.queueRevision)
    throw new Error("任务已被更新，请重新打开后编辑");
  switch (args.action) {
    case "remove":
      await actions.remove(id);
      break;
    case "send":
      await actions.send(id);
      break;
    default:
      throw new Error("队列操作无效");
  }
  return { ok: true };
}
