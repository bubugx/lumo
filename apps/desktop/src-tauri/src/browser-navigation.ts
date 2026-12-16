// The tool owns one browser surface. Keep new-window links in its top document.
// Run in every frame so cross-origin embedded pages get the same behavior.
(() => {
  const opensWindow = (target) => {
    const name = target.toLowerCase();
    if (!target || ["_self", "_parent", "_top"].includes(name)) return false;
    if (name === "_blank") return true;
    return target !== window.name && !window.frames[target];
  };
  const httpUrl = (value) => {
    try {
      const url = new URL(value, document.baseURI);
      return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
        ? url.href
        : null;
    } catch {
      return null;
    }
  };
  window.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
      if (!link || link.hasAttribute("download")) return;
      const target =
        link.getAttribute("target") ??
        document.querySelector("base[target]")?.getAttribute("target");
      if (!target || !opensWindow(target) || !httpUrl(link.href)) return;
      const original = link.getAttribute("target");
      // Preserve the link's native default action, including onclick cancellation,
      // referrer policy and browser history. Restore its markup after that action.
      link.target = "_top";
      setTimeout(() => {
        if (link.getAttribute("target") !== "_top") return;
        if (original === null) link.removeAttribute("target");
        else link.setAttribute("target", original);
      }, 0);
    },
    true,
  );
  const open = window.open;
  window.open = function (url, target = "_blank", features) {
    const href = url == null || url === "" ? null : httpUrl(String(url));
    if (!href || !opensWindow(String(target))) return open.call(this, url, target, features);
    // Match normal popup blocking for scripts without a current user gesture.
    if (navigator.userActivation && !navigator.userActivation.isActive)
      return open.call(this, url, target, features);
    try {
      window.top.location.href = href;
      return null;
    } catch {
      return open.call(this, url, target, features);
    }
  };
})();
