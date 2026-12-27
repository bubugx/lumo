import { localize } from "./mobile-copy";
import type { ConnectionState } from "@lumo/protocol/remote-types";

export type TextScope = {
  deviceId: string;
  sessionId: string;
  messageId: string;
  blockId: string;
  version?: string;
};
export type ConversationPosition = {
  y: number;
  height: number;
  follow: boolean;
  anchorId?: string;
  anchorOffset?: number;
};
type ConversationView = { position?: ConversationPosition; expanded: Set<string> };

/** Private, in-memory UI/read cache. Credentials and transcripts never go to storage. */
export function createConversationCache(maxBytes = 8 * 1024 * 1024, maxViews = 24) {
  const texts = new Map<string, { scope: TextScope; text: string; bytes: number }>();
  const pending = new Map<string, { scope: TextScope; promise: Promise<string> }>();
  const generations = new Map<string, number>();
  const views = new Map<string, { deviceId: string; view: ConversationView }>();
  let bytes = 0;
  const key = (scope: TextScope) =>
    JSON.stringify([
      scope.deviceId,
      scope.sessionId,
      scope.messageId,
      scope.blockId,
      scope.version,
    ]);
  const drop = (id: string) => {
    const entry = texts.get(id);
    if (entry) bytes -= entry.bytes;
    texts.delete(id);
  };
  const clearDevice = (deviceId: string) => {
    generations.set(deviceId, (generations.get(deviceId) || 0) + 1);
    for (const [id, entry] of texts) if (entry.scope.deviceId === deviceId) drop(id);
    for (const [id, entry] of pending) if (entry.scope.deviceId === deviceId) pending.delete(id);
    for (const [id, entry] of views) if (entry.deviceId === deviceId) views.delete(id);
  };
  return {
    peek(scope: TextScope) {
      if (!scope.version) return undefined;
      const id = key(scope),
        entry = texts.get(id);
      if (!entry) return undefined;
      texts.delete(id);
      texts.set(id, entry);
      return entry.text;
    },
    load(scope: TextScope, read: () => Promise<string>) {
      // Older hosts cannot prove that an unchanged preview has unchanged text.
      if (!scope.version) return read();
      const id = key(scope),
        entry = texts.get(id);
      if (entry) return Promise.resolve(entry.text);
      const running = pending.get(id);
      if (running) return running.promise;
      const generation = generations.get(scope.deviceId) || 0;
      const promise = read()
        .then((text) => {
          if ((generations.get(scope.deviceId) || 0) !== generation)
            throw Error(
              localize(
                "电脑授权已变化，请重新读取内容。",
                "Computer authorization changed. Reload the content.",
              ),
            );
          const size = 2 * (id.length + text.length);
          if (size <= maxBytes) {
            while (texts.size && (bytes + size > maxBytes || texts.size >= 64))
              drop(texts.keys().next().value!);
            texts.set(id, { scope, text, bytes: size });
            bytes += size;
          }
          return text;
        })
        .finally(() => {
          if (pending.get(id)?.promise === promise) pending.delete(id);
        });
      pending.set(id, { scope, promise });
      return promise;
    },
    view(deviceId: string, sessionId: string) {
      const id = JSON.stringify([deviceId, sessionId]);
      const existing = views.get(id);
      if (existing) {
        views.delete(id);
        views.set(id, existing);
        return existing.view;
      }
      if (views.size >= maxViews) views.delete(views.keys().next().value!);
      const view: ConversationView = { expanded: new Set() };
      views.set(id, { deviceId, view });
      return view;
    },
    reconcile(state: ConnectionState) {
      const devices = new Set([
        ...[...texts.values()].map((entry) => entry.scope.deviceId),
        ...[...pending.values()].map((entry) => entry.scope.deviceId),
        ...[...views.values()].map((entry) => entry.deviceId),
      ]);
      for (const id of devices) {
        const device = state.devices?.find((device) => device.id === id);
        if (
          !device ||
          device.authorized === false ||
          (state.activeDeviceId === id && state.authorization === "revoked")
        )
          clearDevice(id);
      }
    },
    clearDevice,
  };
}

export const conversationCache = createConversationCache();
