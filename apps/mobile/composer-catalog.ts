import { localize } from "./mobile-copy";
import type { RemoteComposerCatalog } from "@lumo/protocol/remote-types";
export type ComposerScope = {
  deviceId: string;
  sessionId?: string;
  agentId: string;
  workspaceId?: string;
  background?: boolean;
  fileQuery?: string;
};
export const composerScopeKey = (scope: ComposerScope) =>
  JSON.stringify([
    scope.deviceId,
    scope.agentId,
    scope.workspaceId || scope.sessionId || "",
    scope.background === true,
    scope.fileQuery || "",
    scope.background ? scope.sessionId || "" : "",
  ]);
export function composerToken(text: string, caret: number) {
  const match = /(?:^|\s)([@＠/／])([^\s@＠/／]*)$/u.exec(text.slice(0, caret));
  if (match && /[/／]/u.test(match[1]) && text.slice(0, caret - match[2].length - 1).trim())
    return null;
  return match
    ? {
        trigger: /[@＠]/u.test(match[1]) ? ("@" as const) : ("/" as const),
        query: match[2],
        start: caret - match[2].length - 1,
        end: caret,
      }
    : null;
}
export function createComposerCatalogCache(
  request: (scope: ComposerScope, refresh: boolean) => Promise<RemoteComposerCatalog>,
  clock = Date.now,
) {
  const cache = new Map<string, { at: number; catalog: RemoteComposerCatalog }>();
  const pending = new Map<string, Promise<RemoteComposerCatalog>>();
  return {
    peek(scope: ComposerScope) {
      return cache.get(composerScopeKey(scope))?.catalog;
    },
    load(scope: ComposerScope, force = false): Promise<RemoteComposerCatalog> {
      const key = composerScopeKey(scope),
        cached = cache.get(key),
        running = pending.get(key);
      if (running) return running;
      if (!force && cached && clock() - cached.at < 60000) return Promise.resolve(cached.catalog);
      const task = request(scope, force)
        .then((catalog) => {
          if (
            !Array.isArray(catalog.mentions) ||
            !Array.isArray(catalog.commands) ||
            [...catalog.mentions, ...catalog.commands].some(
              (item) => !item || typeof item.id !== "string" || typeof item.name !== "string",
            )
          )
            throw Error(
              localize(
                "电脑返回的引用目录无效，请更新后重试",
                "The computer returned an invalid reference catalog. Update Lumo and try again.",
              ),
            );
          if (!cache.has(key) && cache.size >= 16) cache.delete(cache.keys().next().value!);
          cache.set(key, { at: clock(), catalog });
          return catalog;
        })
        .finally(() => {
          if (pending.get(key) === task) pending.delete(key);
        });
      pending.set(key, task);
      return task;
    },
  };
}
