import { useHub } from "./store";
import { sessionBusy } from "./sessions";
import { canMentionSession } from "./session-mentions";
import type { Session } from "./types";

function metadata(s: Session) {
  return {
    id: s.id,
    name: s.name,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    profileId: s.profileId,
    mode: s.mode,
    archivedAt: s.archivedAt,
    created: s.created,
    status: s.status,
    messageCount: s.messages.length,
  };
}
async function revision(s: Session) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify({ ...metadata(s), lastMessage: s.messages.at(-1)?.id }),
    ),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function manageSessionTool(
  method: string,
  args: Record<string, unknown>,
  source: Session,
) {
  const hub = useHub.getState();
  if (method === "session_list") {
    const items = hub.sessions.filter(
      (s) =>
        (!args.workspaceId || s.workspaceId === args.workspaceId) &&
        (args.archived === undefined || !!s.archivedAt === args.archived) &&
        (args.assignable !== true || canMentionSession(s, source.id)) &&
        s.name.toLowerCase().includes(String(args.query || "").toLowerCase()),
    );
    const offset = Number(args.offset || 0);
    return {
      total: items.length,
      items: items.slice(offset, offset + Number(args.limit || 20)).map(metadata),
    };
  }
  const current = hub.sessions.find((s) => s.id === args.id);
  if (method === "session_get") {
    if (!current) throw Error("会话不存在");
    return { session: metadata(current), revision: await revision(current) };
  }
  if (method === "session_create") {
    if (current) throw Error("会话 ID 已存在，请查询原会话");
    const workspaceId =
      args.workspaceId === undefined ? source.workspaceId : String(args.workspaceId);
    if (workspaceId && !hub.workspaces.some((w) => w.id === workspaceId && !w.hidden))
      throw Error("项目不存在");
    const created: Session = {
      id: String(args.id),
      name: String(args.name).trim(),
      renamed: true,
      workspaceId,
      agentId: source.agentId,
      profileId: source.profileId,
      nativeModel: source.nativeModel,
      providerInstanceId: source.providerInstanceId,
      reasoningEffort: source.reasoningEffort,
      mode: "single",
      roleIds: [],
      status: "idle",
      messages: [],
      nativeIds: {},
      created: Date.now(),
      permissionMode: "ask",
    };
    hub.update({ sessions: [created, ...hub.sessions] });
    try {
      await useHub.getState().save();
    } catch (error) {
      const latest = useHub.getState();
      if (latest.sessions.find((s) => s.id === created.id) === created)
        latest.update({ sessions: latest.sessions.filter((s) => s.id !== created.id) });
      throw error;
    }
    return { session: metadata(created), revision: await revision(created) };
  }
  if (
    !current ||
    (await revision(current)) !== args.revision ||
    useHub.getState().sessions.find((s) => s.id === args.id) !== current
  )
    throw Error("会话已更新，请重新读取");
  if (sessionBusy(current) || current.queuedMessages?.length || current.workflowInProgress)
    throw Error("会话正在执行或排队，请先停止");
  if (current.scheduleId || current.inboxId) throw Error("请通过任务或计划管理其关联会话");
  if ((method === "session_delete" || args.archived === true) && current.id === source.id)
    throw Error("不能删除或归档当前来源会话");
  if (method !== "session_update" && method !== "session_delete") throw Error("未知会话工具");
  const saved = {
    ...current,
    ...(typeof args.name === "string" ? { name: args.name.trim(), renamed: true } : {}),
    ...(typeof args.archived === "boolean"
      ? { archivedAt: args.archived ? Date.now() : undefined }
      : {}),
  };
  const before = { activeSession: hub.activeSession, activeWorkspace: hub.activeWorkspace };
  const removesActive =
    hub.activeSession === current.id && (method === "session_delete" || args.archived === true);
  hub.update({
    sessions:
      method === "session_delete"
        ? hub.sessions.filter((s) => s.id !== current.id)
        : hub.sessions.map((s) => (s.id === current.id ? saved : s)),
    ...(removesActive ? { activeSession: "", activeWorkspace: "" } : {}),
  });
  try {
    await useHub.getState().save();
  } catch (error) {
    const latest = useHub.getState();
    if (
      method === "session_delete"
        ? !latest.sessions.some((s) => s.id === current.id)
        : latest.sessions.find((s) => s.id === current.id) === saved
    )
      latest.update({
        sessions:
          method === "session_delete"
            ? [...latest.sessions, current]
            : latest.sessions.map((s) => (s.id === current.id ? current : s)),
        ...(removesActive && !latest.activeSession ? before : {}),
      });
    throw error;
  }
  return method === "session_delete"
    ? { deleted: true }
    : { session: metadata(saved), revision: await revision(saved) };
}
