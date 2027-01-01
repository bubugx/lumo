/** Coalesce changes until the receiver applies the previous snapshot. Older
 * peers retain the original one-local-write-at-a-time behavior. */
export function coalesceBroadcast(
  send: (receiptId?: string) => Promise<void>,
  delay = 750,
  receiptTimeout = 60000,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let dirty = false;
  let acknowledged = false;
  let sequence = 0;
  let generation = 0;
  let receipt: { id: string; timer: ReturnType<typeof setTimeout>; finish: () => void } | undefined;
  const confirm = (id: string) => {
    if (receipt?.id !== id) return;
    clearTimeout(receipt.timer);
    const finish = receipt.finish;
    receipt = undefined;
    finish();
  };
  const schedule = (immediate = false) => {
    dirty = true;
    if (running || (timer && !immediate)) return;
    clearTimeout(timer);
    const wait = immediate ? 0 : delay;
    timer = setTimeout(() => {
      timer = undefined;
      dirty = false;
      running = true;
      const current = generation;
      const id = acknowledged ? String(++sequence) : undefined;
      // Install the receipt before sending: a fast receiver can acknowledge
      // before the native IPC promise reports that the write was queued.
      const applied = id
        ? new Promise<void>((finish) => {
            const timeout = setTimeout(() => {
              if (receipt?.id !== id) return;
              if (generation === current) dirty = true;
              confirm(id);
            }, receiptTimeout);
            receipt = { id, timer: timeout, finish };
          })
        : Promise.resolve();
      void Promise.resolve()
        .then(() => (generation === current ? send(id) : undefined))
        .then(() => applied)
        .catch(() => {
          // An enqueue failure is not delivery. Retain the latest state until
          // the same authorized connection can accept it or cancel invalidates it.
          if (generation === current) dirty = true;
        })
        .finally(() => {
          if (generation !== current) return;
          if (id) confirm(id);
          running = false;
          if (dirty) schedule();
        });
    }, wait);
  };
  const cancel = ({ keepNegotiation = false } = {}) => {
    generation++;
    running = false;
    clearTimeout(timer);
    timer = undefined;
    dirty = false;
    if (!keepNegotiation) acknowledged = false;
    if (receipt) confirm(receipt.id);
  };
  return {
    schedule,
    cancel,
    confirm,
    negotiate(enabled: boolean) {
      if (acknowledged === enabled) return;
      cancel();
      acknowledged = enabled;
    },
  };
}
