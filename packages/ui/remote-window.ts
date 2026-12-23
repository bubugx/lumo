import { useEffect, useRef, useState } from "react";
import type { RemoteWindowFrame } from "@lumo/protocol/remote-types";

type Request = (method: string, args?: Record<string, unknown>) => Promise<unknown>;
const POLL_MS = 450;

function readFrame(value: unknown): RemoteWindowFrame {
  const frame = value as RemoteWindowFrame | undefined;
  if (!frame || typeof frame.id !== "string" || typeof frame.revision !== "string" ||
      !Number.isSafeInteger(frame.width) || !Number.isSafeInteger(frame.height) ||
      frame.width < 1 || frame.width > 1280 || frame.height < 1 || frame.height > 900 ||
      typeof frame.image !== "string" || !frame.image.startsWith("data:image/jpeg;base64,") ||
      frame.image.length > 160000)
    throw Error("电脑返回的审批画面不完整");
  return frame;
}

export function useRemoteWindow(identity: string | undefined, request: Request) {
  const [entry, setEntry] = useState<{ identity: string; frame: RemoteWindowFrame }>();
  const [issue, setIssue] = useState<{ identity: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const viewer = useRef<{ identity: string; id?: string; submitting: boolean } | null>(null);
  useEffect(() => {
    if (!identity) return;
    const session: NonNullable<typeof viewer.current> = { identity, submitting: false };
    viewer.current = session;
    setEntry(undefined);
    setIssue(undefined);
    setBusy(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let revision: string | undefined;
    const stop = () => {
      clearTimeout(timer);
      if (session.id) {
        const id = session.id;
        session.id = undefined;
        void request("remote_window_close", { id }).catch(() => {});
      }
    };
    const current = () => viewer.current === session;
    const poll = async () => {
      try {
        const result = await (session.id
          ? request("remote_window_frame", { id: session.id, revision })
          : request("remote_window_open"));
        if (result != null) {
          const next = readFrame(result);
          if (!current()) {
            if (!session.id) void request("remote_window_close", { id: next.id }).catch(() => {});
            return;
          }
          session.id = next.id;
          revision = next.revision;
          setEntry({ identity, frame: next });
        }
        if (current()) timer = setTimeout(poll, POLL_MS);
      } catch (error) {
        if (current()) {
          setIssue({ identity, text: error instanceof Error ? error.message : String(error) });
          setEntry(undefined);
          stop();
        }
      }
    };
    void poll();
    return () => {
      viewer.current = null;
      stop();
    };
  }, [identity, request]);
  const frame = entry?.identity === identity ? entry?.frame : undefined;
  const click = async (x: number, y: number) => {
    const session = viewer.current;
    if (!session || session.identity !== identity || session.submitting || !frame?.actions?.some(
      (box) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height,
    )) return;
    session.submitting = true;
    setBusy(true);
    setIssue(undefined);
    try {
      await request("remote_window_click", { id: frame.id, revision: frame.revision, x, y });
    } catch (error) {
      if (viewer.current === session)
        setIssue({ identity: session.identity, text: error instanceof Error ? error.message : String(error) });
    } finally {
      if (viewer.current === session) {
        session.submitting = false;
        setBusy(false);
      }
    }
  };
  return { frame, error: issue?.identity === identity ? issue?.text : undefined, busy, click };
}
