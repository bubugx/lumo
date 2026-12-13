import { useCallback, useMemo, useReducer, useRef } from "react";

type ComposerDraft = { text: string; mentionIds: string[] };
const emptyDraft: ComposerDraft = { text: "", mentionIds: [] };

export function useComposerDraft(workspaceId: string, sessionId?: string) {
  const key =
    "lumo.composer.draft.v1:" + (sessionId ? "chat:" + sessionId : "project:" + workspaceId);
  const storedDraft = useMemo<ComposerDraft>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "null");
      if (typeof saved?.text === "string")
        return {
          text: saved.text,
          mentionIds: Array.isArray(saved.mentionIds)
            ? saved.mentionIds.filter((id: unknown): id is string => typeof id === "string")
            : [],
        };
    } catch {
      /* The editor also works when local storage is unavailable. */
    }
    return emptyDraft;
  }, [key]);
  const drafts = useRef(new Map<string, ComposerDraft>());
  const [, redraw] = useReducer((revision: number) => revision + 1, 0);
  const updateDraft = useCallback(
    (update: (current: ComposerDraft) => ComposerDraft) => {
      const previous = drafts.current.get(key) ?? storedDraft;
      const next = update(previous);
      if (next === previous) return;
      drafts.current.set(key, next);
      // Persist each committed edit before the next render, since a dying
      // renderer may never run a delayed save or pagehide callback.
      try {
        if (next.text || next.mentionIds.length) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
      } catch {
        /* The current draft remains editable in memory. */
      }
      redraw();
    },
    [key, storedDraft],
  );

  return { draft: drafts.current.get(key) ?? storedDraft, updateDraft };
}
