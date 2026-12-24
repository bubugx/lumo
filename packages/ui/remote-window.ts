import { useEffect, useRef, useState } from "react";
import type { RemoteScreenInput, RemoteWindowFrame } from "@lumo/protocol/remote-types";

type Request = (method: string, args?: Record<string, unknown>) => Promise<unknown>;
const POLL_MS = 220;
const MAX_IDLE_POLL_MS = POLL_MS * 4;
const INPUT_INTERVAL_MS = 32;
const SCROLL_LIFETIME_MS = 450;
// Match the host's input freshness limit even before a broken socket closes.
const FRAME_DEADLINE_MS = 4000;
const JPEG_PREFIX = "data:image/jpeg;base64,";
const SECURE_INPUT_RETRY_MS = 1000;
function isSecureInput(text: string) {
  return (
    text === "Mac 正在接收安全输入，远程桌面已暂停" ||
    text === "Mac 正在接收安全输入，远程桌面已停止"
  );
}
let viewerSequence = 0;
type Scroll = Extract<RemoteScreenInput, { kind: "scroll" }>;
type ScrollBatch = { action: Scroll; frame: RemoteWindowFrame; until: number };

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

export function useRemoteWindow(
  identity: string | undefined,
  request: Request,
  { online = true, positionedScroll = false } = {},
) {
  const [entry, setEntry] = useState<{ identity: string; frame: RemoteWindowFrame }>();
  const [issue, setIssue] = useState<{ identity: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(true);
  const [secureInput, setSecureInput] = useState(false);
  const viewer = useRef<{
    identity: string;
    request: Request;
    frame?: RemoteWindowFrame;
    submitting: boolean;
    stale: boolean;
    moving?: Promise<boolean>;
    scrolling?: Promise<boolean>;
    pendingScroll?: ScrollBatch;
    lastInput: number;
    protectionEpoch: number;
    secureInput: boolean;
    pauseForSecureInput: () => void;
    refresh: () => void;
    fail: (text: string) => void;
  } | null>(null);
  useEffect(() => {
    setEntry((previous) => (previous?.identity === identity ? previous : undefined));
    setIssue(undefined);
    setBusy(false);
    setStale(true);
    setSecureInput(false);
    if (!identity || !online) return;
    const viewerId = `${Date.now()}-${++viewerSequence}`;
    const session: NonNullable<typeof viewer.current> = {
      identity,
      request,
      submitting: false,
      stale: true,
      lastInput: -Infinity,
      protectionEpoch: 0,
      secureInput: false,
      pauseForSecureInput: () => {
        if (!current()) return;
        session.protectionEpoch++;
        session.secureInput = true;
        session.scrolling = undefined;
        markStale(true);
        setEntry(undefined);
        setIssue(undefined);
        setSecureInput(true);
        if (!polling) schedule(SECURE_INPUT_RETRY_MS);
      },
      refresh: () => {
        interval = POLL_MS;
        if (!polling && timer && nextPoll > Date.now() + POLL_MS) schedule(POLL_MS);
      },
      fail: (text) => {
        if (!current()) return;
        setIssue({ identity, text });
        setEntry(undefined);
        setBusy(false);
        setStale(true);
        setSecureInput(false);
        stop();
      },
    };
    viewer.current = session;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let freshness: ReturnType<typeof setTimeout> | undefined;
    let interval = POLL_MS;
    let nextPoll = 0;
    let polling = false;
    let openRetries = 0;
    const current = () => viewer.current === session;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      nextPoll = Date.now() + delay;
      timer = setTimeout(poll, delay);
    };
    const markStale = (value: boolean) => {
      if (!current()) return;
      session.stale = value;
      if (value) session.pendingScroll = undefined;
      setStale(value);
    };
    const stop = () => {
      if (!current()) return;
      viewer.current = null;
      clearTimeout(timer);
      clearTimeout(freshness);
      if (session.frame)
        void request("remote_screen_close", { id: session.frame.id }).catch(() => {});
    };
    const poll = async () => {
      polling = true;
      const previous = session.frame;
      const protectionEpoch = session.protectionEpoch;
      try {
        const result = await (previous
          ? request("remote_screen_frame", { id: previous.id, revision: previous.revision })
          : request("remote_screen_open", { viewer: viewerId }));
        if (
          session.protectionEpoch !== protectionEpoch ||
          (session.secureInput && result == null)
        ) {
          if (current()) schedule(SECURE_INPUT_RETRY_MS);
          return;
        }
        if (!previous || result != null) {
          const next = readFrame(result);
          if (previous && next.id !== previous.id) throw Error("远程画面已切换，请重新打开");
          if (!current()) {
            if (!previous) void request("remote_screen_close", { id: next.id }).catch(() => {});
            return;
          }
          session.frame = next;
          openRetries = 0;
          setEntry({ identity, frame: next });
        }
        if (current()) {
          if (session.secureInput) {
            session.secureInput = false;
            setSecureInput(false);
          }
          clearTimeout(freshness);
          markStale(false);
          freshness = setTimeout(() => markStale(true), FRAME_DEADLINE_MS);
          interval = result == null ? Math.min(MAX_IDLE_POLL_MS, 2 * interval) : POLL_MS;
          schedule(interval);
        }
      } catch (error) {
        if (!current()) return;
        const text = error instanceof Error ? error.message : String(error);
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        if (isSecureInput(text)) {
          session.pauseForSecureInput();
          schedule(SECURE_INPUT_RETRY_MS);
        } else if (previous && text === "远程桌面已关闭，请重新连接") {
          session.frame = undefined;
          markStale(true);
          schedule(POLL_MS);
        } else if (
          code === "disconnected" ||
          code === "paused" ||
          text === "当前远程连接已变化" ||
          ((code === "timeout" ||
            text === "桌面画面暂时无法更新" ||
            text === "电脑正在处理较多请求，请稍后核对原操作") &&
            (previous || openRetries++ < 2))
        ) {
          markStale(true);
          schedule(500);
        } else session.fail(text);
      } finally {
        polling = false;
      }
    };
    void poll();
    return stop;
  }, [identity, request, online]);
  const frame = entry?.identity === identity ? entry?.frame : undefined;
  const input = async (action: RemoteScreenInput, displayed = frame): Promise<boolean> => {
    const session = viewer.current;
    const moving = action.kind === "move";
    if (
      !session ||
      !online ||
      session.identity !== identity ||
      session.request !== request ||
      !displayed ||
      session.stale ||
      session.submitting ||
      (moving && session.moving) ||
      session.frame?.id !== displayed.id
    )
      return false;
    const protectionEpoch = session.protectionEpoch;
    const sameViewer = () => viewer.current === session && session.frame?.id === displayed.id;
    const current = () => sameViewer() && session.protectionEpoch === protectionEpoch;
    const send = (action: RemoteScreenInput, frame: RemoteWindowFrame) =>
      request("remote_screen_input", { id: frame.id, revision: frame.revision, action });
    const ready = async () => {
      const delay = session.lastInput + INPUT_INTERVAL_MS - Date.now();
      if (delay > 0) await new Promise((done) => setTimeout(done, delay));
      return current() && !session.stale;
    };
    const reportInputError = (error: unknown) => {
      if (!sameViewer()) return;
      const text = error instanceof Error ? error.message : String(error);
      // A lock ends this viewer even if a secure prompt just paused its input.
      if (text === "电脑已锁定或不在当前登录桌面") return session.fail(text);
      if (session.protectionEpoch !== protectionEpoch) return;
      if (isSecureInput(text)) session.pauseForSecureInput();
      else setIssue({ identity: session.identity, text });
    };
    if (action.kind === "scroll") {
      const pending = session.pendingScroll;
      const now = Date.now();
      const merge =
        pending &&
        now < pending.until &&
        Math.sign(pending.action.delta) === Math.sign(action.delta) &&
        Math.abs((pending.action.x ?? 0) - (action.x ?? 0)) < 0.04 &&
        Math.abs((pending.action.y ?? 0) - (action.y ?? 0)) < 0.04;
      const delta = Math.max(-10, Math.min(10, action.delta + (merge ? pending.action.delta : 0)));
      session.pendingScroll = {
        action: { ...action, delta },
        frame: displayed,
        until: now + SCROLL_LIFETIME_MS,
      };
      session.refresh();
      if (session.scrolling) return true;
      session.scrolling = (async () => {
        try {
          if (session.moving && !(await session.moving)) return false;
          while (session.pendingScroll && (await ready())) {
            const batch = session.pendingScroll;
            session.pendingScroll = undefined;
            if (!batch || Date.now() >= batch.until) break;
            const { delta, x, y } = batch.action;
            if (!positionedScroll && x !== undefined && y !== undefined) {
              await send({ kind: "move", x, y }, batch.frame);
              if (!current() || session.stale || Date.now() >= batch.until) break;
            }
            await send(positionedScroll ? batch.action : { kind: "scroll", delta }, batch.frame);
            if (!current()) return false;
            session.lastInput = Date.now();
            session.refresh();
            setIssue(undefined);
          }
          return current() && !session.stale;
        } catch (error) {
          reportInputError(error);
          return false;
        } finally {
          if (session.protectionEpoch === protectionEpoch) {
            session.pendingScroll = undefined;
            session.scrolling = undefined;
          }
        }
      })();
      return true;
    }
    if (moving && session.scrolling) return false;
    session.submitting = !moving;
    setBusy(true);
    setIssue(undefined);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // Reserve one explicit action behind a hover, and discard it if the move stalls.
      if (session.moving && !(await session.moving)) return false;
      if (session.scrolling) {
        session.pendingScroll = undefined;
        const completed = await Promise.race([
          session.scrolling,
          new Promise<false>((done) => {
            timeout = setTimeout(() => done(false), 1000);
          }),
        ]);
        if (!completed) return false;
      }
      const submit = async () => {
        if (!(await ready())) return false;
        await send(action, displayed);
        return true;
      };
      if (moving) {
        session.moving = Promise.race([
          submit(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(Error("鼠标移动超时，请核对画面后重试")), 1000);
          }),
        ]);
        if (!(await session.moving)) return false;
      } else {
        if (!(await submit())) return false;
        session.lastInput = Date.now();
      }
      if (current()) session.refresh();
      return current();
    } catch (error) {
      reportInputError(error);
      return false;
    } finally {
      clearTimeout(timeout);
      if (viewer.current === session) {
        if (moving) session.moving = undefined;
        else session.submitting = false;
        setBusy(session.submitting);
      }
    }
  };
  return {
    frame,
    error: issue?.identity === identity ? issue?.text : undefined,
    busy,
    stale: !online || stale,
    secureInput: online && secureInput,
    onFrameError: (failed: RemoteWindowFrame) => {
      const session = viewer.current;
      if (session?.frame === failed && !session.secureInput)
        session.fail("无法显示电脑桌面画面，请重新打开");
    },
    input,
  };
}
