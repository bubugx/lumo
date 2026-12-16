/** Keep one snapshot in flight and coalesce changes into its latest successor. */
export function coalesceBroadcast(send: () => Promise<void>, delay = 750) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let dirty = false;
  const schedule = () => {
    dirty = true;
    if (timer || running) return;
    timer = setTimeout(() => {
      timer = undefined;
      dirty = false;
      running = true;
      void send()
        .catch(() => {})
        .finally(() => {
          running = false;
          if (dirty) schedule();
        });
    }, delay);
  };
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    dirty = false;
  };
  return { schedule, cancel };
}
