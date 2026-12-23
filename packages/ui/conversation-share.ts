import { useEffect, useMemo, useRef, useState } from "react";
import {
  legacyShareBytes,
  publishPairedShare,
  redactShareText,
  shareContentError,
  shareDefaultTitle,
  shareDefaultLifetimeMs,
  shareExpiryError,
  shareLimits,
  shareMaskToken,
  type ShareCall,
  type ShareDraftMessage,
  type ShareHistory,
  type ShareRecord,
} from "@lumo/protocol/conversation-share";

export type ShareDraftTarget = {
  sessionId: string;
  transport?: "paired" | "legacy";
  title?: string;
  anchorId?: string;
};
export type TextSelection = { start: number; end: number };
export type DraftMessage = ShareDraftMessage & {
  included: boolean;
  sourceLength: number;
  masks: TextSelection[];
};
export type ShareTextPart = { text: string; marked?: boolean; masked?: boolean };
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function shareTextParts(row: DraftMessage, preview: boolean): ShareTextPart[] {
  const parts: ShareTextPart[] = [];
  let start = 0;
  function addPlain(text: string) {
    const chunks = text.split(shareMaskToken);
    chunks.forEach((chunk, index) => {
      if (index) parts.push({ text: shareMaskToken, masked: true });
      if (chunk) parts.push({ text: chunk });
    });
  }
  for (const mask of row.masks) {
    addPlain(row.text.slice(start, mask.start));
    parts.push(
      preview
        ? { text: shareMaskToken, masked: true }
        : { text: row.text.slice(mask.start, mask.end), marked: true },
    );
    start = mask.end;
  }
  addPlain(row.text.slice(start));
  return parts;
}

function sourceOffset(masks: TextSelection[], offset: number, end: boolean) {
  let delta = 0;
  for (const mask of masks) {
    const start = mask.start - delta;
    if (offset <= start) break;
    if (offset < start + shareMaskToken.length) return end ? mask.end : mask.start;
    delta += mask.end - mask.start - shareMaskToken.length;
  }
  return offset + delta;
}

function mergeMasks(masks: TextSelection[]) {
  const result: TextSelection[] = [];
  for (const mask of masks.sort((left, right) => left.start - right.start)) {
    const last = result.at(-1);
    if (last && last.end >= mask.start) last.end = Math.max(last.end, mask.end);
    else result.push({ ...mask });
  }
  return result;
}

export function useShareDraft(call: ShareCall, target: ShareDraftTarget, newId: () => string) {
  const [messages, setMessages] = useState<DraftMessage[]>([]);
  const [previous, setPrevious] = useState<string | null>();
  const [title, setTitle] = useState(target.title || shareDefaultTitle);
  const [expiresAt, setExpiresAt] = useState(
    () => Math.floor((Date.now() + shareDefaultLifetimeMs) / 60000) * 60000,
  );
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [published, setPublished] = useState<ShareRecord>();
  const [started, setStarted] = useState(false);
  const busy = useRef(false);
  const publishAttempt = useRef<{ body: string; requestId: string }>(undefined);

  async function run<T>(work: () => Promise<T>) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setError("");
    try {
      return await work();
    } catch (error) {
      setError(errorText(error));
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  function readHistory(mode: "initial" | "older" | "all" = "older") {
    return run(async () => {
      let before = previous;
      let count = messages.length;
      let pages = 0;
      let foundAnchor = !target.anchorId;
      do {
        if (before === null) break;
        const page = await call<ShareHistory>("share_history", {
          sessionId: target.sessionId,
          ...(before ? { before } : {}),
        });
        const rows = page.messages.map((row) => ({
          ...row,
          included: false,
          sourceLength: row.text.length,
          masks: [],
        }));
        foundAnchor ||= rows.some((row) => row.id === target.anchorId);
        count += rows.length;
        before = page.previous;
        setPrevious(before);
        setMessages((old) => {
          const known = new Set(old.map((row) => row.id));
          return [...rows.filter((row) => !known.has(row.id)), ...old];
        });
        setStarted(true);
        pages++;
      } while (
        before !== null &&
        (mode === "all"
          ? count <= shareLimits.messages
          : mode === "initial" && (pages < 3 || (!foundAnchor && pages < 18)))
      );
      if (mode !== "all") return;
      if (before !== null || count > shareLimits.messages)
        throw Error(`会话超过 ${shareLimits.messages} 条消息，请选择其中一部分`);
      setMessages((old) => old.map((row) => ({ ...row, included: true })));
    });
  }

  // Each mounted draft owns one session. A new session opens a new draft.
  useEffect(() => {
    void readHistory("initial");
  }, []);

  function change(id: string, update: (row: DraftMessage) => DraftMessage) {
    setMessages((old) => old.map((row) => (row.id === id ? update(row) : row)));
  }

  function edit(id: string, selection: TextSelection, mode: "mask" | "keep", preview: boolean) {
    if (selection.start >= selection.end) return;
    change(id, (row) => {
      const start = preview ? sourceOffset(row.masks, selection.start, false) : selection.start;
      const end = preview ? sourceOffset(row.masks, selection.end, true) : selection.end;
      if (start < 0 || start >= end || end > row.text.length) return row;
      if (mode === "mask")
        return { ...row, included: true, masks: mergeMasks([...row.masks, { start, end }]) };
      return {
        ...row,
        included: true,
        text: row.text.slice(start, end),
        masks: row.masks
          .filter((mask) => mask.start < end && mask.end > start)
          .map((mask) => ({
            start: Math.max(mask.start, start) - start,
            end: Math.min(mask.end, end) - start,
          })),
        truncated: false,
      };
    });
  }

  function readMore(row: DraftMessage) {
    return run(async () => {
      const next = await call<{ text: string; nextOffset: number | null }>("share_text", {
        sessionId: target.sessionId,
        messageId: row.id,
        offset: row.sourceLength,
        ...(row.revision ? { revision: row.revision } : {}),
      });
      change(row.id, (current) => ({
        ...current,
        text: current.text + next.text,
        sourceLength: next.nextOffset ?? current.sourceLength + next.text.length,
        truncated: next.nextOffset !== null,
      }));
    });
  }

  const included = useMemo(() => messages.filter(({ included }) => included), [messages]);
  const content = useMemo(
    () => ({
      title: redactShareText(title.trim() || shareDefaultTitle).slice(0, shareLimits.title),
      messages: included.map((row) => ({
        role: row.role,
        text: shareTextParts(row, true)
          .map((part) => part.text)
          .join(""),
      })),
    }),
    [included, title],
  );
  const validation = included.some((row) => row.truncated)
    ? "所选消息还有未加载的内容，请加载余下文字、仅保留选区，或取消勾选。"
    : shareContentError(content, target.transport === "legacy" ? legacyShareBytes : undefined);
  const publish = () =>
    run(async () => {
      if (validation || published) return;
      const expiry = shareExpiryError(expiresAt);
      if (expiry) throw Error(expiry);
      const body = JSON.stringify({ ...content, expiresAt });
      if (publishAttempt.current?.body !== body)
        publishAttempt.current = { body, requestId: newId() };
      const payload = { ...content, expiresAt, requestId: publishAttempt.current.requestId };
      const { share } =
        target.transport === "paired"
          ? await publishPairedShare(call, payload)
          : await call<{ share: ShareRecord }>("share_create", { payload });
      setPublished(share);
    });

  return {
    messages,
    included,
    content,
    started,
    previous,
    working,
    error,
    published,
    validation,
    title,
    setTitle,
    expiresAt,
    setExpiresAt,
    readHistory,
    readMore,
    edit,
    publish,
    include: (id: string, included: boolean) => change(id, (row) => ({ ...row, included })),
    allSelected: previous === null && messages.length > 0 && included.length === messages.length,
    toggleAll: () => {
      if (previous === null && included.length === messages.length)
        setMessages((old) => old.map((row) => ({ ...row, included: false })));
      else return readHistory("all");
    },
    includeFrom: (id: string) =>
      setMessages((old) => {
        const index = old.findIndex((row) => row.id === id);
        return index < 0
          ? old
          : old.map((row, i) => (i < index ? row : { ...row, included: true }));
      }),
  };
}

export function useShareManager(call: ShareCall) {
  const [shares, setShares] = useState<ShareRecord[]>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);

  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setError("");
    try {
      await action();
    } catch (error) {
      setError(errorText(error));
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  function refresh() {
    return run(async () => setShares((await call<{ shares: ShareRecord[] }>("share_list")).shares));
  }

  useEffect(() => {
    void refresh();
  }, []);

  return {
    shares,
    working,
    error,
    refresh,
    update: (id: string, expiresAt: number) =>
      run(async () => {
        const error = shareExpiryError(expiresAt);
        if (error) throw Error(error);
        const { share } = await call<{ share: ShareRecord }>("share_update", {
          id,
          payload: { expiresAt },
        });
        setShares((old) => old?.map((row) => (row.id === share.id ? share : row)));
      }),
    remove: (id: string) =>
      run(async () => {
        await call("share_delete", { id });
        setShares((old) => old?.filter((row) => row.id !== id));
      }),
  };
}
