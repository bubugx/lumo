import { useCallback, useEffect, useMemo, useState } from "react";
import { createStore } from "zustand/vanilla";

export function composerDraftKey(workspaceId: string, sessionId?: string) {
  return "lumo.composer.draft.v1:" + (sessionId ? "chat:" + sessionId : "project:" + workspaceId);
}
export function readVoiceDraft(workspaceId: string, sessionId?: string): string {
  const saved = JSON.parse(
    localStorage.getItem(composerDraftKey(workspaceId, sessionId)) || "null",
  );
  return typeof saved?.text === "string" ? saved.text : "";
}
export function writeVoiceDraft(workspaceId: string, sessionId: string | undefined, text: string) {
  const key = composerDraftKey(workspaceId, sessionId);
  const saved = JSON.parse(localStorage.getItem(key) || "null");
  const draft = { text, mentionIds: Array.isArray(saved?.mentionIds) ? saved.mentionIds : [] };
  localStorage.setItem(key, JSON.stringify(draft));
  window.dispatchEvent(new CustomEvent("lumo:draft-updated", { detail: { key, draft } }));
}

type ComposerDraft = { text: string; mentionIds: string[] };
const emptyDraft: ComposerDraft = { text: "", mentionIds: [] };

export function useComposerDraft(workspaceId: string, sessionId?: string) {
  const key = composerDraftKey(workspaceId, sessionId);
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
  const [drafts] = useState(() => createStore<Record<string, ComposerDraft>>(() => ({})));
  const getDraft = useCallback(
    () => drafts.getState()[key] ?? storedDraft,
    [drafts, key, storedDraft],
  );
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string; draft: ComposerDraft }>).detail;
      if (detail.key === key) drafts.setState({ [key]: detail.draft });
    };
    window.addEventListener("lumo:draft-updated", receive);
    return () => window.removeEventListener("lumo:draft-updated", receive);
  }, [drafts, key]);
  const updateDraft = useCallback(
    (update: (current: ComposerDraft) => ComposerDraft) => {
      const previous = getDraft();
      const next = update(previous);
      if (next === previous) return;
      // Persist each committed edit before the next render, since a dying
      // renderer may never run a delayed save or pagehide callback.
      try {
        if (next.text || next.mentionIds.length) localStorage.setItem(key, JSON.stringify(next));
        else localStorage.removeItem(key);
      } catch {
        /* The current draft remains editable in memory. */
      }
      drafts.setState({ [key]: next });
    },
    [drafts, getDraft, key],
  );

  return { getDraft, subscribe: drafts.subscribe, updateDraft };
}
