import { create } from "zustand";
import type { Message } from "./types";

export interface SessionDelivery {
  key: string;
  pluginId: string;
  pluginName: string;
  kind: "requirement" | "design" | "deployment";
  id: string;
  title: string;
  number?: string;
  status?: string;
  revision?: number;
  documentRevision?: number;
  nodeId?: string;
  createdAt?: number;
  createdByRoleId?: string;
  updatedAt?: number;
  association: "session" | "project";
  primary?: boolean;
  canOpen?: boolean;
}
export interface DeliverySnapshot {
  resources: SessionDelivery[];
  errors: { pluginId: string; message: string }[];
}
const empty: DeliverySnapshot = { resources: [], errors: [] };
export const useSessionDeliveries = create<{
  sessions: Record<string, DeliverySnapshot>;
}>(() => ({ sessions: {} }));
export function sessionDeliveries(sessionId: string) {
  return useSessionDeliveries.getState().sessions[sessionId] || empty;
}
const pending = new Map<string, Promise<DeliverySnapshot>>();
const checked = new Map<string, number>();
/** Shared between the conversation and visualization panels; never one query
 * per historical message, and never load the actual documents into the chat. */
export function refreshSessionDeliveries(
  sessionId: string,
  read: () => Promise<DeliverySnapshot>,
  maxAge = 0,
): Promise<DeliverySnapshot> {
  if (
    maxAge &&
    useSessionDeliveries.getState().sessions[sessionId] &&
    Date.now() - (checked.get(sessionId) || 0) < maxAge
  )
    return Promise.resolve(sessionDeliveries(sessionId));
  const active = pending.get(sessionId);
  if (active) return active;
  const request = read()
    .then((snapshot) => {
      checked.set(sessionId, Date.now());
      if (JSON.stringify(snapshot) !== JSON.stringify(sessionDeliveries(sessionId)))
        useSessionDeliveries.setState((s) => ({
          sessions: {
            ...Object.fromEntries(
              Object.entries(s.sessions)
                .filter(([id]) => id !== sessionId)
                .slice(-31),
            ),
            [sessionId]: snapshot,
          },
        }));
      return snapshot;
    })
    .finally(() => {
      if (pending.get(sessionId) === request) pending.delete(sessionId);
    });
  pending.set(sessionId, request);
  return request;
}
export const usePluginResourceFocus = create<{
  sessionId: string;
  pluginId: string;
  key: string;
  revision: number;
}>(() => ({ sessionId: "", pluginId: "", key: "", revision: 0 }));

export function deliveriesForMessage(resources: SessionDelivery[], message: Message) {
  if (!message.finishedAt) return [];
  return resources.filter(
    (r) =>
      r.association === "session" &&
      (!message.teamTaskId || (!!r.createdByRoleId && r.createdByRoleId === message.roleId)) &&
      // Only attribute a record whose actual creation falls inside this turn.
      // Later edits remain visible in the conversation's persistent collection.
      r.createdAt &&
      r.createdAt >= message.time &&
      r.createdAt <= message.finishedAt!,
  );
}
