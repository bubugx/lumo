import { useCallback, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { MANUAL_ROLE_MENTION_PREFIX, mentionedRoleId } from "./role-mode";

const composerDraftPrefix = "lumo.composer.draft.v1:";
const sessionDraftPrefix = `${composerDraftPrefix}chat:`;

export function composerDraftKey(workspaceId: string, sessionId?: string) {
  return sessionId
    ? sessionDraftPrefix + sessionId
    : `${composerDraftPrefix}project:${workspaceId}`;
}
type ComposerRoleSelection = { mode: "role" | "team"; roleIds: string[] };
type ComposerDraft = {
  text: string;
  mentionIds: string[];
  roleSelection?: ComposerRoleSelection;
};
const emptyDraft: ComposerDraft = { text: "", mentionIds: [] };
const composerRoleIds = createStore<Record<string, string | undefined>>(() => ({}));

function composerRoleId(draft: ComposerDraft) {
  const legacy = draft.mentionIds.filter((id) => id.startsWith(MANUAL_ROLE_MENTION_PREFIX));
  if (legacy.length)
    return legacy.length === 1 ? mentionedRoleId(legacy[0]) || undefined : undefined;
  if (draft.roleSelection?.mode === "role" && draft.roleSelection.roleIds.length === 1)
    return draft.roleSelection.roleIds[0];
}

function readDraft(key: string): ComposerDraft {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (typeof saved?.text !== "string") return emptyDraft;
    const selection = saved.roleSelection;
    const roleIds: string[] = Array.isArray(selection?.roleIds)
      ? selection.roleIds.filter((id: unknown): id is string => typeof id === "string" && !!id)
      : [];
    return {
      text: saved.text,
      mentionIds: Array.isArray(saved.mentionIds)
        ? saved.mentionIds.filter((id: unknown): id is string => typeof id === "string")
        : [],
      ...(selection?.mode === "team" || (selection?.mode === "role" && roleIds.length === 1)
        ? { roleSelection: { mode: selection.mode, roleIds } }
        : {}),
    };
  } catch {
    return emptyDraft;
  }
}

export function useComposerRoleId(sessionId?: string) {
  const key = sessionId ? composerDraftKey("", sessionId) : undefined;
  const storedRoleId = useMemo(() => (key ? composerRoleId(readDraft(key)) : undefined), [key]);
  return useStore(composerRoleIds, (ids) =>
    key && Object.hasOwn(ids, key) ? ids[key] : storedRoleId,
  );
}

export function useComposerDraft(workspaceId: string, sessionId?: string) {
  const key = composerDraftKey(workspaceId, sessionId);
  const storedDraft = useMemo(() => readDraft(key), [key]);
  const [drafts] = useState(() => createStore<Record<string, ComposerDraft>>(() => ({})));
  const getDraft = useCallback(
    () => drafts.getState()[key] ?? storedDraft,
    [drafts, key, storedDraft],
  );
  const writeDraft = useCallback(
    (draftKey: string, next: ComposerDraft, previous: ComposerDraft) => {
      // Persist each committed edit before the next render.
      try {
        if (next.text || next.mentionIds.length || next.roleSelection)
          localStorage.setItem(draftKey, JSON.stringify(next));
        else localStorage.removeItem(draftKey);
      } catch {
        /* The current draft remains editable in memory. */
      }
      drafts.setState({ [draftKey]: next });
      if (draftKey.startsWith(sessionDraftPrefix)) {
        const roleIds = composerRoleIds.getState();
        const previousRoleId = Object.hasOwn(roleIds, draftKey)
          ? roleIds[draftKey]
          : composerRoleId(previous);
        const roleId = composerRoleId(next);
        if (roleId !== previousRoleId) composerRoleIds.setState({ [draftKey]: roleId });
      }
    },
    [drafts],
  );
  const updateDraft = useCallback(
    (update: (current: ComposerDraft) => ComposerDraft, targetSessionId?: string) => {
      const draftKey = targetSessionId ? composerDraftKey("", targetSessionId) : key;
      const previous =
        draftKey === key ? getDraft() : (drafts.getState()[draftKey] ?? readDraft(draftKey));
      const next = update(previous);
      if (next !== previous) writeDraft(draftKey, next, previous);
    },
    [drafts, getDraft, key, writeDraft],
  );
  const moveDraft = (targetSessionId: string) => {
    const targetKey = composerDraftKey("", targetSessionId);
    const current = getDraft();
    writeDraft(targetKey, current, drafts.getState()[targetKey] ?? readDraft(targetKey));
    writeDraft(key, emptyDraft, current);
  };

  return { getDraft, subscribe: drafts.subscribe, updateDraft, moveDraft };
}
