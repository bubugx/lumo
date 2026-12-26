import type { Session } from "./types";
import type { CompanionState } from "./companion-motion";
import { advanceLumoMotion, type LumoMotionFrame, type LumoWork } from "@lumo/protocol/lumo";

const active = new Set(["approval", "thinking", "running", "queued", "paused", "stopping"]);

export function petStatus(
  sessions: Session[],
  activeSession: string,
  now = Date.now(),
  concierge?: {
    frames: Map<string, LumoMotionFrame>;
    work: (parentId: string) => Pick<LumoWork, "id" | "status">[];
  },
) {
  const visible = sessions.filter((session) => !session.archivedAt && !session.skydive);
  const parentIds = new Set(visible.map((session) => session.lumoDelegation?.parentSessionId));
  const motions = new Map<string, LumoMotionFrame>();
  const tasks = visible
    .flatMap((session) => {
      const message = session.messages.findLast((item) => item.role === "user");
      const isConcierge =
        session.kind === "lumo" ||
        parentIds.has(session.id) ||
        message?.mentionIds?.includes("lumo:guide");
      const queued =
        !!session.queuedMessages?.length || session.messages.some((m) => m.queuePending);
      let status: CompanionState = ["thinking", "approval"].includes(session.status)
        ? session.status
        : queued
          ? session.queuePaused
            ? "paused"
            : "queued"
          : "idle";
      if (isConcierge) {
        const frame = advanceLumoMotion(
          concierge?.frames.get(session.id),
          session.id,
          { status: session.status, queueCount: Number(queued), queuePaused: session.queuePaused },
          concierge?.work(session.id) || [],
          now,
        );
        motions.set(session.id, frame);
        status = frame.base;
      }
      if (!active.has(status)) return [];
      const latest = session.messages
        .findLast((item) => item.role === "assistant" && !item.segmentClosed)
        ?.blocks.filter((b) => b.type === "thought" || b.type === "tool")
        .at(-1);
      const motion =
        status === "thinking" &&
        (session.lumoDelegation ||
          (!isConcierge &&
            latest?.type === "tool" &&
            !["completed", "failed", "error"].includes(latest.status || "")))
          ? "running"
          : status;
      return [
        {
          id: session.id,
          title: session.name,
          status,
          motion,
          time: session.messages.at(-1)?.time || session.created,
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.status === "approval") - Number(a.status === "approval") || b.time - a.time,
    );
  if (concierge) {
    concierge.frames.clear();
    for (const [id, frame] of motions) concierge.frames.set(id, frame);
  }
  const recent = visible
    .flatMap((session) =>
      session.messages.filter(
        (m) =>
          m.role === "assistant" &&
          m.finishedAt &&
          m.finishedAt <= now &&
          now - m.finishedAt < 6500 &&
          (!concierge ||
            !motions.has(session.lumoDelegation?.parentSessionId || session.id) ||
            (m.status !== "completed" && !session.lumoDelegation)),
      ),
    )
    .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))[0];
  const first =
    tasks.find((t) => t.status === "approval") ||
    tasks.find((t) => ["thinking", "running"].includes(t.status)) ||
    tasks[0];
  const settled = [...motions.values()]
    .filter((frame) => frame.until > now && !active.has(frame.base))
    .sort((a, b) => b.until - a.until)[0];
  const recentStatus =
    recent?.status === "completed" || recent?.status === "error" || recent?.status === "cancelled"
      ? recent.status
      : "idle";
  const idleStatus = settled?.state || recentStatus;
  return {
    status: first?.status || idleStatus,
    animationStatus: first?.motion || idleStatus,
    animationUntil: first
      ? undefined
      : settled?.until || (recent?.finishedAt ? recent.finishedAt + 6500 : undefined),
    count: tasks.length,
    sessionId: first?.id || activeSession,
    title: first?.title || "Lumo 陪着你",
    tasks: tasks.map(({ id, title, status }) => ({ id, title, status })),
  };
}
