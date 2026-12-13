(() => {
  if (CSS.supports("top", "anchor(top)") && CSS.supports("width", "anchor-size(width)")) return;

  // Code OSS overlays use CSS anchors, which older system WebKit versions discard.
  const prefix = "--overlay-anchor-";
  const properties = new Map([
    ["anchor-name", "--lumo-anchor-name"],
    ["position-anchor", "--lumo-position-anchor"],
  ]);
  const prototype = CSSStyleDeclaration.prototype;
  const setProperty = prototype.setProperty;
  const removeProperty = prototype.removeProperty;
  const getPropertyValue = prototype.getPropertyValue;
  let frame = 0;
  const observed = new Set<Element>();
  const resize = new ResizeObserver(() => schedule());
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(layout);
  };
  const layout = () => {
    frame = 0;
    const anchors = new Map<string, Element>();
    for (const node of document.querySelectorAll<HTMLElement>('[style*="--lumo-anchor-name"]'))
      anchors.set(node.style.getPropertyValue("--lumo-anchor-name"), node);
    for (const node of observed) {
      if (![...anchors.values()].includes(node)) {
        resize.unobserve(node);
        observed.delete(node);
      }
    }
    for (const node of anchors.values()) {
      if (!observed.has(node)) {
        observed.add(node);
        resize.observe(node);
      }
    }
    for (const node of document.querySelectorAll<HTMLElement>(
      '[style*="--lumo-position-anchor"]',
    )) {
      const anchor = anchors.get(node.style.getPropertyValue("--lumo-position-anchor"));
      if (!anchor || !anchor.getClientRects().length) continue;
      const box = anchor.getBoundingClientRect();
      const values = {
        position: "fixed",
        top: `${box.top}px`,
        left: `${box.left}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
      };
      for (const [key, value] of Object.entries(values))
        if (node.style.getPropertyValue(key) !== value) setProperty.call(node.style, key, value);
    }
  };
  prototype.setProperty = function (name, value, priority) {
    const alias = properties.get(name);
    if (alias && value?.startsWith(prefix)) {
      setProperty.call(this, alias, value, priority);
      schedule();
    }
    return setProperty.call(this, name, value, priority);
  };
  prototype.removeProperty = function (name) {
    const alias = properties.get(name);
    if (alias) {
      removeProperty.call(this, alias);
      schedule();
    }
    return removeProperty.call(this, name);
  };
  prototype.getPropertyValue = function (name) {
    const alias = properties.get(name);
    return (alias && getPropertyValue.call(this, alias)) || getPropertyValue.call(this, name);
  };
  const mutations = new MutationObserver((records) => {
    if (
      records.some(
        (record) =>
          record.target instanceof Element &&
          [...observed].some(
            (anchor) => record.target === anchor || (record.target as Element).contains(anchor),
          ),
      )
    )
      schedule();
  });
  mutations.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["style", "class", "hidden"],
  });
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", schedule, true);
})();
