// A miniature is the original live webview. Its first click restores the tool;
// it must never activate a page control hidden beneath the miniature overlay.
(() => {
  const intercept = event => {
    if (!window.__lumoMirror || !event.isTrusted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click') location.href = 'lumo-route://event?payload=' + encodeURIComponent(JSON.stringify({ restore: true }));
  };
  for (const name of ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu', 'wheel'])
    window.addEventListener(name, intercept, { capture: true, passive: false });
})();
