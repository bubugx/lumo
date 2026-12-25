import type { Session, Role, Workspace } from "./types";

// Versions describe immutable source objects; generating one never hashes or
// expands message bodies. A new renderer epoch invalidates old remote caches.
const epoch = crypto.randomUUID();
let sequence = 0;
const objects = new WeakMap<object, string>();
const sessions = new WeakMap<
  Session,
  {
    roles: Role[];
    workspaces: Workspace[];
    version: string;
  }
>();
const next = () => `${epoch}:${++sequence}`;

export function remoteContentVersion(source: object) {
  let version = objects.get(source);
  if (!version) objects.set(source, (version = next()));
  return version;
}

export function remoteSessionVersion(session: Session, roles: Role[], workspaces: Workspace[]) {
  const previous = sessions.get(session);
  if (previous?.roles === roles && previous.workspaces === workspaces) return previous.version;
  const version = next();
  sessions.set(session, { roles, workspaces, version });
  return version;
}

export function withViewedSessionResult(session: Session, resultId: string): Session {
  const viewed = { ...session, viewedResultId: resultId };
  // The sidebar result changes, but cached conversation details and history stay valid.
  const version = sessions.get(session);
  if (version) sessions.set(viewed, version);
  return viewed;
}
