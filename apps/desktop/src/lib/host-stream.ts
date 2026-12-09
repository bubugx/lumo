import type { AgentEvent, Snapshot } from "./types";

export type StoredHostEvent = {
  sequence: number;
  commandId: string;
  sessionId: string;
  kind: string;
  data: Record<string, unknown>;
  at: number;
};
export type HostReplay = {
  events: StoredHostEvent[];
  nextCursor: number;
  snapshotRequired: boolean;
  hasMore: boolean;
};
export type HostDelivery = { sequence: number; event: AgentEvent };
export type HostCheckpoint = {
  cursor: number;
  snapshot: Snapshot;
  createdAt: number;
};
type Options = {
  cursor: () => number;
  replay: (cursor: number) => Promise<HostReplay>;
  apply: (event: StoredHostEvent) => void;
  error: (error: unknown) => void;
  snapshot?: () => Promise<HostCheckpoint>;
  restore?: (snapshot: Snapshot) => void;
};

/** A single ordered projection for live delivery and durable replay. The
 * session snapshot and cursor must be persisted together by apply(). This
 * deliberately has no independent localStorage cursor that could outrun data. */
export function createHostStream(options: Options) {
  let stopped = false;
  let pumping: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pollDelay: (() => number) | undefined;
  let pollingAdaptive = false;
  let lastLiveAt = -Infinity;
  let polling = false;
  let dirty = false;
  const pending = new Map<number, StoredHostEvent>();
  const cursor = () => options.cursor() || 0;
  const apply = (event: StoredHostEvent) => {
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 1)
      throw new Error("宿主事件序号无效");
    if (event.sequence <= cursor()) return;
    if (event.sequence !== cursor() + 1)
      throw new Error("宿主事件缺失，正在重新读取执行记录");
    options.apply(event);
    if (cursor() !== event.sequence) throw new Error("执行投影未保存对应游标");
  };
  const drain = () => {
    for (const sequence of pending.keys())
      if (sequence <= cursor()) pending.delete(sequence);
    for (;;) {
      const next = pending.get(cursor() + 1);
      if (!next) break;
      apply(next);
      pending.delete(next.sequence);
    }
  };
  const replay = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    dirty = true;
    if (!pumping) {
      pumping = (async () => {
        do {
          dirty = false;
          const page = await options.replay(cursor());
          if (stopped) return;
          if (page.snapshotRequired) {
            if (!options.snapshot || !options.restore)
              throw new Error(
                "本机执行记录已超出可恢复范围，请保留当前会话并重新加载最新快照；不会重复执行任务。",
              );
            const checkpoint = await options.snapshot();
            if (stopped) return;
            if (
              !Number.isSafeInteger(checkpoint.cursor) ||
              checkpoint.cursor < page.nextCursor ||
              checkpoint.cursor <= cursor() ||
              checkpoint.snapshot.hostEventCursor !== checkpoint.cursor
            )
              throw new Error("宿主恢复快照游标无效，当前会话未被替换");
            options.restore(checkpoint.snapshot);
            if (cursor() !== checkpoint.cursor)
              throw new Error("恢复投影未保存对应游标");
            drain();
            dirty = true;
            continue;
          }
          if (page.hasMore && !page.events.length)
            throw new Error("宿主事件分页没有进展");
          for (let i = 0; i < page.events.length; i++) {
            apply(page.events[i]);
            // Yield without requestAnimationFrame: hidden windows must keep
            // consuming the host stream and remain responsive on restore.
            if (i > 0 && i % 50 === 0)
              await new Promise((resolve) => setTimeout(resolve, 0));
            if (stopped) return;
          }
          if (page.nextCursor !== cursor())
            throw new Error("宿主事件游标与分页内容不一致");
          drain();
          dirty ||= page.hasMore;
        } while (!stopped && dirty);
      })().finally(() => {
        pumping = undefined;
      });
    }
    return pumping;
  };
  // Live delivery keeps polling on errors. Startup and structural mutations
  // await replay directly so they can stop if the projection is incomplete.
  const sync = () => replay().catch(options.error);
  const poll = async (force = false) => {
    if (stopped || !pollDelay || polling) return;
    clearTimeout(timer);
    const remaining = lastLiveAt + pollDelay() - performance.now();
    if (!force && pollingAdaptive && remaining > 0) {
      timer = setTimeout(poll, remaining);
      return;
    }
    polling = true;
    try {
      await sync();
    } finally {
      polling = false;
      if (!stopped) timer = setTimeout(poll, pollDelay());
    }
  };
  return {
    sync,
    replay,
    receiveRecord(event: StoredHostEvent) {
      if (stopped || event.sequence <= cursor()) return;
      if(JSON.stringify(event).length>32768){void sync();return;}
      pending.set(event.sequence,event);
      if (pending.size > 128) pending.clear();
      try {
        if (!pumping) drain();
        if (event.sequence <= cursor()) lastLiveAt = performance.now();
      } catch (error) {options.error(error);}
      if (pending.size) void sync();
    },
    receive(delivery: HostDelivery) {
      if (stopped || delivery.sequence <= cursor()) return;
      const event: StoredHostEvent = {
        sequence: delivery.sequence,
        commandId: delivery.event.runId,
        sessionId: delivery.event.sessionId,
        kind: "agent." + delivery.event.kind,
        data: delivery.event.data,
        at: Date.now(),
      };
      if (!pumping && event.sequence === cursor() + 1) {
        try {
          apply(event);
          lastLiveAt = performance.now();
          return;
        } catch (error) {
          options.error(error);
        }
      }
      // Bound memory during a stalled replay; discarded previews are already
      // durable and will be fetched again, never discarded from the outbox.
      if (pending.size >= 128) pending.clear();
      if (JSON.stringify(event).length > 32768) {
        void sync();
        return;
      }
      pending.set(event.sequence, event);
      try {
        if (!pumping) drain();
      } catch (error) {
        options.error(error);
      }
      if (pending.size) void sync();
    },
    startPolling(delay: number | (() => number) = 1500) {
      if (stopped || pollDelay) return;
      pollingAdaptive = typeof delay === "function";
      pollDelay = typeof delay === "number" ? () => delay : delay;
      if (typeof delay === "number") void poll();
      else timer = setTimeout(poll, pollDelay());
    },
    wakePolling() {
      if (stopped || !pollDelay || polling) return;
      clearTimeout(timer);
      timer = setTimeout(() => void poll(true), 0);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      pending.clear();
    },
  };
}
