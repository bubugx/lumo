import { useEffect, useRef, useState } from "react";
import type { RemoteScreenInput, RemoteWindowFrame } from "@lumo/protocol/remote-types";

type Request = (method: string, args?: Record<string, unknown>) => Promise<unknown>;
const POLL_MS = 220;
// Match the host's input freshness limit even before a broken socket closes.
const FRAME_DEADLINE_MS = 4000;
const JPEG_PREFIX = "data:image/jpeg;base64,";

function readFrame(value: unknown): RemoteWindowFrame {
  const frame = value as RemoteWindowFrame | undefined;
  if (
    !frame ||
    typeof frame.id !== "string" ||
    !frame.id.trim() ||
    typeof frame.revision !== "string" ||
    !frame.revision.trim() ||
    !Number.isSafeInteger(frame.width) ||
    !Number.isSafeInteger(frame.height) ||
    frame.width < 1 ||
    frame.width > 1440 ||
    frame.height < 1 ||
    frame.height > 1000 ||
    typeof frame.image !== "string" ||
    !frame.image.startsWith(JPEG_PREFIX) ||
    frame.image.length === JPEG_PREFIX.length ||
    frame.image.length > JPEG_PREFIX.length + 320_000
  )
    throw Error("电脑返回的桌面画面不完整");
  return frame;
}

export function useRemoteWindow(identity: string | undefined, request: Request) {
  const [entry, setEntry] = useState<{ identity: string; frame: RemoteWindowFrame }>();
  const [issue, setIssue] = useState<{ identity: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const viewer = useRef<{
    identity: string;
    frame?: RemoteWindowFrame;
    submitting: boolean;
    moving?: Promise<unknown>;
  } | null>(null);
  useEffect(() => {
    setEntry(undefined);
    setIssue(undefined);
    setBusy(false);
    if (!identity) return;
    const session: NonNullable<typeof viewer.current> = { identity, submitting: false };
    viewer.current = session;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => viewer.current === session;
    const stop = () => {
      if (!current()) return;
      viewer.current = null;
      clearTimeout(timer);
      if (session.frame)
        void request("remote_screen_close", { id: session.frame.id }).catch(() => {});
    };
    const fail = (text: string) => {
      if (!current()) return;
      setIssue({ identity, text });
      setEntry(undefined);
      setBusy(false);
      stop();
    };
    const poll = async () => {
      try {
        const previous = session.frame;
        if (previous)
          timer = setTimeout(
            () => fail("桌面画面更新超时，请重新打开"),
            FRAME_DEADLINE_MS - POLL_MS,
          );
        const result = await (previous
          ? request("remote_screen_frame", { id: previous.id, revision: previous.revision })
          : request("remote_screen_open"));
        clearTimeout(timer);
        if (!previous || result != null) {
          const next = readFrame(result);
          if (previous && next.id !== previous.id) throw Error("远程画面已切换，请重新打开");
          if (!current()) {
            if (!previous) void request("remote_screen_close", { id: next.id }).catch(() => {});
            return;
          }
          session.frame = next;
          setEntry({ identity, frame: next });
        }
        if (current()) timer = setTimeout(poll, POLL_MS);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    };
    void poll();
    return stop;
  }, [identity, request]);
  const frame = entry?.identity === identity ? entry?.frame : undefined;
  const input = async (action: RemoteScreenInput): Promise<boolean> => {
    const session = viewer.current;
    const moving = action.kind === "move";
    if (
      !session ||
      session.identity !== identity ||
      !frame ||
      session.submitting ||
      (moving && session.moving) ||
      session.frame?.id !== frame.id
    )
      return false;
    const current = () => viewer.current === session;
    session.submitting = !moving;
    setBusy(true);
    setIssue(undefined);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // Reserve one explicit action behind a hover, and discard it if the move stalls.
      if (session.moving) {
        await session.moving;
        if (!current()) return false;
      }
      const target = { id: frame.id, revision: frame.revision };
      const sent = request("remote_screen_input", { ...target, action });
      if (moving) {
        session.moving = Promise.race([
          sent,
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(Error("鼠标移动超时，请核对画面后重试")), 1000);
          }),
        ]);
        await session.moving;
      } else await sent;
      return current();
    } catch (error) {
      if (current())
        setIssue({
          identity: session.identity,
          text: error instanceof Error ? error.message : String(error),
        });
      return false;
    } finally {
      clearTimeout(timeout);
      if (current()) {
        if (moving) session.moving = undefined;
        else session.submitting = false;
        setBusy(session.submitting);
      }
    }
  };
  return { frame, error: issue?.identity === identity ? issue?.text : undefined, busy, input };
}
