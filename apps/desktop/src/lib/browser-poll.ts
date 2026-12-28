/** Wait for native work before scheduling more, and give a stalled view time to recover. */
export function pollBrowser(poll: () => Promise<void>, interval: number, visible: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;
  let delay = interval;

  async function tick() {
    if (stopped || running || !visible()) return;
    running = true;
    try {
      await poll();
      delay = interval;
    } catch {
      delay = Math.min(delay * 2, 15_000);
    } finally {
      running = false;
      if (!stopped && visible()) timer = setTimeout(() => void tick(), delay);
    }
  }

  function wake() {
    clearTimeout(timer);
    delay = interval;
    void tick();
  }

  wake();
  return {
    wake,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
