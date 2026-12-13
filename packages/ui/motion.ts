const query = "(prefers-reduced-motion: reduce)";

export function isReducedMotion(host: Document = document): boolean {
  return (
    host.documentElement.dataset.motion === "reduce" ||
    !!host.defaultView?.matchMedia?.(query)?.matches
  );
}

export function canAnimate(host: Document = document): boolean {
  return (
    !isReducedMotion(host) && !host.hidden && host.documentElement.dataset.surface !== "hidden"
  );
}

/** CSS, script animations and canvas render loops observe the same live policy. */
export function subscribeMotion(changed: () => void, host: Document = document): () => void {
  const media = host.defaultView?.matchMedia?.(query);
  const observer = new MutationObserver(changed);
  observer.observe(host.documentElement, {
    attributes: true,
    attributeFilter: ["data-motion", "data-surface"],
  });
  media?.addEventListener("change", changed);
  host.addEventListener("visibilitychange", changed);
  return () => {
    observer.disconnect();
    media?.removeEventListener("change", changed);
    host.removeEventListener("visibilitychange", changed);
  };
}
