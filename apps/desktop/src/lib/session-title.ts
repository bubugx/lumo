import policy from "../../src-tauri/resources/session-title.json";
import type { Session } from "./types";

export const wantsSessionTitle = (
  session: Pick<Session, "renamed" | "scheduleId" | "titleStatus">,
) => !session.renamed && !session.scheduleId && session.titleStatus !== "generated";

export function sessionTitleInstructions(session: Session, roleId?: string) {
  return session.titleStatus === "pending" &&
    wantsSessionTitle(session) &&
    (!roleId || roleId === session.teamRun?.coordinatorId)
    ? policy
    : "";
}

export function applySessionTitle(session: Session, title: unknown): Session {
  if (!wantsSessionTitle(session) || typeof title !== "string") return session;
  const value = title.trim();
  // eslint-disable-next-line no-control-regex -- Reject control characters at the input boundary.
  if ([...value].length < 2 || [...value].length > 48 || /[<>\r\n\x00-\x1f]/.test(value))
    return session;
  return { ...session, name: value, titleStatus: "generated" };
}
