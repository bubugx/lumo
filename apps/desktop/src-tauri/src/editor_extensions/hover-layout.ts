(() => {
  if (window.top !== window) return;
  // The embedded WebView and its native mask cannot paint outside their editor/sidebar region.
  const offsets = new WeakMap<HTMLElement, { x: number; y: number }>();
  const observed = new Set<Element>();
  let target: Element | undefined;
  let frame = 0;
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(layout);
  };
  const resize = new ResizeObserver(schedule);
  const assign = (style: CSSStyleDeclaration, name: string, value: string) => {
    if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
  };
  const overlays = ".monaco-hover, .notifications-toasts, .notifications-center";
  const layout = () => {
    frame = 0;
    for (const node of observed)
      if (!node.isConnected) {
        resize.unobserve(node);
        observed.delete(node);
      }
    const editor = document.querySelector<HTMLElement>(".part.editor");
    const workbench = editor?.closest<HTMLElement>(".monaco-workbench");
    if (
      editor &&
      workbench &&
      document.documentElement.hasAttribute("data-lumo-fixed-layout") &&
      workbench.querySelector(".notifications-toasts, .notifications-center")
    ) {
      // The workbench spans the host's file list and terminal cutouts. Its
      // notifications must use the visible editor's bounds instead of the window.
      const bounds = editor.getBoundingClientRect();
      const host = workbench.getBoundingClientRect();
      const padding = Math.min(8, bounds.width / 4, bounds.height / 4);
      for (const [name, value] of Object.entries({
        left: bounds.left - host.left + padding,
        right: host.right - bounds.right + padding,
        top: bounds.top - host.top + padding,
        bottom: host.bottom - bounds.bottom + padding,
        width: bounds.width - padding * 2,
        height: bounds.height - padding * 2,
      }))
        assign(workbench.style, `--lumo-notification-${name}`, `${Math.max(0, value)}px`);
      if (!observed.has(editor)) {
        resize.observe(editor);
        observed.add(editor);
      }
    }
    for (const hover of document.querySelectorAll<HTMLElement>(".monaco-hover")) {
      if (!hover.getClientRects().length || getComputedStyle(hover).visibility === "hidden")
        continue;
      const origin = target?.isConnected ? target : document.activeElement;
      const part =
        hover.closest(".part") ||
        origin?.closest(".part") ||
        document.querySelector(".part.editor");
      const bounds = part?.getBoundingClientRect() || {
        left: 0,
        top: 0,
        right: innerWidth,
        bottom: innerHeight,
        width: innerWidth,
        height: innerHeight,
      };
      if (bounds.width <= 0 || bounds.height <= 0) continue;
      const padding = Math.min(8, bounds.width / 4, bounds.height / 4);
      assign(hover.style, "max-width", `${bounds.width - padding * 2}px`);
      assign(hover.style, "max-height", `${bounds.height - padding * 2}px`);
      assign(hover.style, "overflow-y", "auto");
      const box = hover.getBoundingClientRect();
      const previous = offsets.get(hover) || { x: 0, y: 0 };
      const x = box.x - previous.x,
        y = box.y - previous.y;
      let top = y;
      if (y < bounds.top + padding && origin?.closest(".part") === part) {
        const anchor = origin.getBoundingClientRect();
        if (anchor.bottom + padding + box.height <= bounds.bottom - padding)
          top = anchor.bottom + padding;
      }
      const next = {
        x: Math.max(bounds.left + padding, Math.min(x, bounds.right - padding - box.width)) - x,
        y: Math.max(bounds.top + padding, Math.min(top, bounds.bottom - padding - box.height)) - y,
      };
      offsets.set(hover, next);
      assign(hover.style, "translate", `${next.x}px ${next.y}px`);
      if (!observed.has(hover)) {
        resize.observe(hover);
        observed.add(hover);
      }
      if (part && !observed.has(part)) {
        resize.observe(part);
        observed.add(part);
      }
    }
  };
  document.addEventListener(
    "pointerover",
    (event) => {
      if (event.target instanceof Element && !event.target.closest(".monaco-hover"))
        target = event.target;
    },
    true,
  );
  new MutationObserver((records) => {
    if (
      records.some(
        (record) =>
          (record.target instanceof Element &&
            (record.target.matches(".part.editor") ||
              record.target.closest(overlays) ||
              record.target.querySelector(overlays))) ||
          (record.type === "childList" &&
            [...record.addedNodes, ...record.removedNodes].some(
              (node) =>
                node instanceof Element && (node.matches(overlays) || node.querySelector(overlays)),
            )),
      )
    )
      schedule();
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["style", "class", "hidden"],
  });
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", schedule, true);
})();
