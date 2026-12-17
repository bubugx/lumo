/** A low-frequency heartbeat works in WebKit too, where Long Tasks is absent.
 * Hidden pages are excluded and reports contain only elapsed milliseconds. */
export function monitorEventLoop(report: (delay: number) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = performance.now();
  let reported = -Infinity;
  let stopped = false;
  const tick = () => {
    if (stopped || document.visibilityState !== "visible") return;
    const now = performance.now();
    const delay = now - last - 1000;
    if (delay >= 250 && now - reported >= 30_000) {
      reported = now;
      report(delay);
    }
    last = now;
    timer = setTimeout(tick, 1000);
  };
  const visibility = () => {
    clearTimeout(timer);
    if (stopped || document.visibilityState !== "visible") return;
    last = performance.now();
    timer = setTimeout(tick, 1000);
  };
  document.addEventListener("visibilitychange", visibility);
  visibility();
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", visibility);
  };
}
