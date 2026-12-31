import { useEffect, useMemo, useRef, useState } from "react";
import { uiText } from "./locale-source.ts";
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
export type RenderedShareSelection = {
  pieces: string[];
  prefix: string;
  suffix: string;
};
export type DraftMessage = ShareDraftMessage & {
  included: boolean;
  sourceLength: number;
  masks: TextSelection[];
  kept?: boolean;
};
export type ShareTextPart = { text: string; marked?: boolean; masked?: boolean };
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function splitsSurrogate(text: string, offset: number) {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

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

export function sharePreviewText(row: DraftMessage) {
  if (!row.masks.length) return row.text;
  return shareTextParts(row, true)
    .map((part) => part.text)
    .join("");
}

export function shareMaskRanges(row: DraftMessage, preview: boolean) {
  let delta = 0;
  return row.masks.map((mask) => {
    const start = mask.start + delta;
    const end = preview ? start + shareMaskToken.length : mask.end;
    if (preview) delta += shareMaskToken.length - (mask.end - mask.start);
    return { start, end, mask };
  });
}

export function shareMasksInSelection(
  row: DraftMessage,
  selection: TextSelection,
  preview: boolean,
) {
  return shareMaskRanges(row, preview)
    .filter(({ start, end }) => selection.start <= start && selection.end >= end)
    .map(({ mask }) => mask);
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
    if (last && last.end > mask.start) last.end = Math.max(last.end, mask.end);
    else result.push({ ...mask });
  }
  return result;
}

const markdownGap = /^(?:[\s*_~`>|#[\]{}()+.\\-]|\n[\t ]*\d{1,9}[.)](?=[\t ])|<br\s*\/?>)*$/i;
const contextText = (value: string) =>
  value.replace(/^[\t ]*\d{1,9}[.)](?=[\t ])/gm, "").replace(/[\s*_~`>|#[\]{}()+.\\-]+/g, "");

export function shareSelectionInSource(
  text: string,
  selection: RenderedShareSelection,
  redact: "selection" | "source" | false = "selection",
) {
  const matchText = (value: string) => (redact === "selection" ? redactShareText(value) : value);
  const sourceContext = (value: string) =>
    contextText(redact === "source" ? redactShareText(value) : value);
  const pieces = selection.pieces.map((piece) => matchText(piece).trim()).filter(Boolean);
  if (!pieces.length) return;
  const [first, ...rest] = pieces;
  const prefix = contextText(matchText(selection.prefix));
  const suffix = contextText(matchText(selection.suffix));
  let best: TextSelection | undefined;
  let bestScore = -1;
  for (let start = text.indexOf(first); start !== -1; start = text.indexOf(first, start + 1)) {
    let end = start + first.length;
    for (const piece of rest) {
      const next = text.indexOf(piece, end);
      if (next === -1 || !markdownGap.test(text.slice(end, next))) {
        end = -1;
        break;
      }
      end = next + piece.length;
    }
    if (end === -1) continue;
    const before = sourceContext(text.slice(Math.max(0, start - 120), start));
    const after = sourceContext(text.slice(end, end + 120));
    let left = 0;
    let right = 0;
    while (
      left < prefix.length &&
      left < before.length &&
      prefix.at(-left - 1) === before.at(-left - 1)
    )
      left++;
    while (right < suffix.length && right < after.length && suffix[right] === after[right]) right++;
    const score = left + right;
    if (score > bestScore) {
      best = { start, end };
      bestScore = score;
    } else if (score === bestScore) {
      if (score === prefix.length + suffix.length) return;
      best = undefined;
    }
  }
  return best;
}

export function useShareDraft(
  call: ShareCall,
  target: ShareDraftTarget | undefined,
  newId: () => string,
) {
  const [owner, setOwner] = useState(target);
  const [messages, setMessages] = useState<DraftMessage[]>([]);
  const [previous, setPrevious] = useState<string | null>();
  const fallbackTitle = uiText(shareDefaultTitle, "Shared conversation");
  const [draftTitle, setTitle] = useState<string | undefined>(target?.title || undefined);
  const title = draftTitle ?? fallbackTitle;
  const [expiresAt, setExpiresAt] = useState(
    () => Math.floor((Date.now() + shareDefaultLifetimeMs) / 60000) * 60000,
  );
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [published, setPublished] = useState<ShareRecord>();
  const [started, setStarted] = useState(false);
  const operation = useRef<AbortController>(undefined);
  const publishAttempt = useRef<{ body: string; requestId: string }>(undefined);

  if (owner !== target) {
    setOwner(target);
    setMessages([]);
    setPrevious(undefined);
    setTitle(target?.title || undefined);
    setExpiresAt(Math.floor((Date.now() + shareDefaultLifetimeMs) / 60000) * 60000);
    setWorking(false);
    setError("");
    setPublished(undefined);
    setStarted(false);
  }

  async function run<T>(work: (signal: AbortSignal) => Promise<T>) {
    if (operation.current || !target) return;
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    setWorking(true);
    setError("");
    try {
      return await work(signal);
    } catch (error) {
      if (!signal.aborted) setError(errorText(error));
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        setWorking(false);
      }
    }
  }

  function readHistory(
    mode: "initial" | "older" | "all" = "older",
    until?: string,
    apply?: (row: DraftMessage) => void,
  ) {
    if (!target) return;
    return run(async (signal) => {
      let before = previous;
      const cursors = new Set(before ? [before] : []);
      let count = messages.length;
      let pages = 0;
      const anchor = until || target.anchorId;
      let foundAnchor = !anchor;
      do {
        if (before === null) break;
        const page = await call<ShareHistory>("share_history", {
          sessionId: target.sessionId,
          ...(before ? { before } : {}),
        });
        if (signal.aborted) return;
        if (page.previous !== null) {
          if (!page.previous || cursors.has(page.previous))
            throw Error(
              uiText(
                "历史消息位置已失效，请重新打开分享预览。",
                "The message history has changed. Reopen the share preview.",
              ),
            );
          cursors.add(page.previous);
        }
        const rows = page.messages.map((row) => ({
          ...row,
          included: false,
          sourceLength: row.text.length,
          masks: [],
        }));
        const found = rows.find((row) => row.id === anchor);
        foundAnchor ||= !!found;
        count += rows.length;
        before = page.previous;
        setPrevious(before);
        setMessages((old) => {
          const known = new Set(old.map((row) => row.id));
          return [...rows.filter((row) => !known.has(row.id)), ...old];
        });
        setStarted(true);
        pages++;
        if (until && found) {
          apply?.(found);
          return;
        }
      } while (
        before !== null &&
        (until
          ? !foundAnchor
          : mode === "all"
            ? count <= shareLimits.messages
            : mode === "initial" && (pages < 3 || (!foundAnchor && pages < 18)))
      );
      if (until)
        throw Error(
          uiText(
            "这条消息的正文不可分享，或已发生变化。请重新进入分享选择。",
            "The message cannot be shared or has changed. Start the selection again.",
          ),
        );
      if (mode !== "all") return;
      if (before !== null || count > shareLimits.messages)
        throw Error(
          uiText(
            `会话超过 ${shareLimits.messages} 条消息，请选择其中一部分`,
            `This conversation has over ${shareLimits.messages} messages. Select a smaller portion to share.`,
          ),
        );
      setMessages((old) => old.map((row) => ({ ...row, included: true })));
    });
  }

  useEffect(() => {
    void readHistory("initial");
    return () => {
      operation.current?.abort();
      operation.current = undefined;
      publishAttempt.current = undefined;
    };
  }, [target]);

  const byId = useMemo(() => new Map(messages.map((row) => [row.id, row])), [messages]);

  function withMessage(id: string, apply: (row: DraftMessage) => void) {
    if (operation.current) return;
    setError("");
    const row = byId.get(id);
    if (row) apply(row);
    else void readHistory("older", id, apply);
  }

  function change(id: string, update: (row: DraftMessage) => DraftMessage) {
    setMessages((old) => old.map((row) => (row.id === id ? update(row) : row)));
  }

  function edit(id: string, selection: TextSelection, mode: "mask" | "keep", preview: boolean) {
    if (selection.start >= selection.end) return;
    change(id, (row) => {
      let start = preview ? sourceOffset(row.masks, selection.start, false) : selection.start;
      let end = preview ? sourceOffset(row.masks, selection.end, true) : selection.end;
      if (start < 0 || start >= end || end > row.text.length) return row;
      if (splitsSurrogate(row.text, start)) start--;
      if (splitsSurrogate(row.text, end)) end++;
      if (mode === "mask") return { ...row, masks: mergeMasks([...row.masks, { start, end }]) };
      return {
        ...row,
        included: true,
        kept: true,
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

  function unmask(id: string, masks: readonly TextSelection[]) {
    if (operation.current || !masks.length) return;
    setError("");
    change(id, (row) => ({
      ...row,
      masks: row.masks.filter(
        (mask) => !masks.some(({ start, end }) => start === mask.start && end === mask.end),
      ),
    }));
  }

  function editRendered(
    id: string,
    rendered: RenderedShareSelection,
    mode: "mask" | "keep",
    preview = false,
  ) {
    if (operation.current) return false;
    const apply = (row: DraftMessage) => {
      const text = preview ? sharePreviewText(row) : row.text;
      const selection = shareSelectionInSource(text, rendered);
      if (!selection) {
        setError(
          uiText(
            "这段文字无法定位，请在同一段正文内重新选取。",
            "Could not locate the selection. Select text within one paragraph and try again.",
          ),
        );
        return false;
      }
      setError("");
      edit(id, selection, mode, preview);
      return true;
    };
    const row = byId.get(id);
    if (row) return apply(row);
    withMessage(id, apply);
    return false;
  }

  function readMore(row: DraftMessage) {
    if (!target) return;
    return run(async (signal) => {
      const next = await call<{ text: string; nextOffset: number | null }>("share_text", {
        sessionId: target.sessionId,
        messageId: row.id,
        offset: row.sourceLength,
        ...(row.revision ? { revision: row.revision } : {}),
      });
      if (signal.aborted) return;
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
      title: redactShareText(title.trim() || fallbackTitle)
        .slice(0, shareLimits.title)
        .replace(/\p{Surrogate}/gu, "")
        .trimEnd(),
      messages: included.map((row) => ({
        role: row.role,
        text: sharePreviewText(row).replace(/\p{Surrogate}/gu, "�"),
        ...(row.agent ? { agent: row.agent } : {}),
      })),
    }),
    [fallbackTitle, included, title],
  );
  const validation = included.some((row) => row.truncated)
    ? uiText(
        "所选消息还有未加载的内容，请加载余下文字、仅保留选区，或取消勾选。",
        "Some selected messages are incomplete. Load the remaining text, keep an excerpt, or deselect those messages.",
      )
    : shareContentError(
        content,
        target?.transport === "legacy" ? legacyShareBytes : undefined,
        uiText,
      );
  const publish = () => {
    if (!target) return;
    return run(async (signal) => {
      if (validation || published) return;
      const expiry = shareExpiryError(expiresAt, undefined, uiText);
      if (expiry) throw Error(expiry);
      const body = JSON.stringify({ ...content, expiresAt });
      if (publishAttempt.current?.body !== body)
        publishAttempt.current = { body, requestId: newId() };
      const payload = { ...content, expiresAt, requestId: publishAttempt.current.requestId };
      const { share } =
        target.transport === "paired"
          ? await publishPairedShare(call, payload, signal, uiText)
          : await call<{ share: ShareRecord }>("share_create", { payload });
      if (!signal.aborted) setPublished(share);
    });
  };

  return {
    messages,
    byId,
    included,
    content,
    started,
    previous,
    working,
    error,
    setError,
    published,
    validation,
    title,
    setTitle,
    expiresAt,
    setExpiresAt,
    readHistory,
    readMore,
    withMessage,
    edit,
    editRendered,
    unmask,
    publish,
    include: (id: string, included: boolean) =>
      withMessage(id, () => change(id, (row) => ({ ...row, included }))),
    allSelected: previous === null && messages.length > 0 && included.length === messages.length,
    toggleAll: () => {
      if (previous === null && included.length === messages.length)
        setMessages((old) => old.map((row) => ({ ...row, included: false })));
      else return readHistory("all");
    },
    includeFrom: (id: string) =>
      withMessage(id, () =>
        setMessages((old) => {
          const index = old.findIndex((row) => row.id === id);
          return index < 0
            ? old
            : old.map((row, i) => (i < index ? row : { ...row, included: true }));
        }),
      ),
  };
}

export function useShareManager(call: ShareCall, active = true) {
  const [shares, setShares] = useState<ShareRecord[]>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const backgroundRead = useRef<Promise<ShareRecord[]> | undefined>(undefined);

  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    // A background list read must not overwrite a newer action's result.
    backgroundRead.current = undefined;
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

  const readShares = async () => (await call<{ shares: ShareRecord[] }>("share_list")).shares;
  function refresh() {
    return run(async () => setShares(await readShares()));
  }

  useEffect(() => {
    if (!active || busy.current) return;
    const initial = shares === undefined;
    if (initial) {
      setWorking(true);
      setError("");
    }
    // A previous visit can still be reading a list from before a new share was published.
    const request = readShares();
    backgroundRead.current = request;
    void request
      .then(
        (next) => {
          if (backgroundRead.current !== request) return;
          setShares(next);
          setError("");
        },
        (error) => {
          // Keep the last successful list available if revalidation fails.
          if (initial && backgroundRead.current === request) setError(errorText(error));
        },
      )
      .finally(() => {
        if (backgroundRead.current !== request) return;
        backgroundRead.current = undefined;
        if (initial) setWorking(false);
      });
  }, [active]);

  return {
    shares,
    working,
    error,
    refresh,
    update: (id: string, expiresAt: number) =>
      run(async () => {
        const error = shareExpiryError(expiresAt, undefined, uiText);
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
