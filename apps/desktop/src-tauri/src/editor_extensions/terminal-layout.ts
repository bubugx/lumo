declare const __LUMO_TERMINAL_HEIGHT__: number;

(() => {
  const panel = document.querySelector<HTMLElement>(".part.panel");
  if (!panel?.clientHeight) return false;
  const bounds = panel.getBoundingClientRect();
  if (Math.abs(bounds.height - __LUMO_TERMINAL_HEIGHT__) <= 1) return true;
  const sash = [...document.querySelectorAll<HTMLElement>(".monaco-sash.horizontal")].find(
    (node) => {
      const box = node.getBoundingClientRect();
      return (
        !node.closest(".part") &&
        !node.classList.contains("disabled") &&
        Math.abs(box.top + box.height / 2 - bounds.top) < 8 &&
        box.width >= bounds.width - 20
      );
    },
  );
  if (!sash) return false;
  const x = bounds.left + bounds.width / 2;
  const y = bounds.top;
  const next = y + bounds.height - __LUMO_TERMINAL_HEIGHT__;
  sash.dispatchEvent(
    new MouseEvent("mousedown", {
      bubbles: true,
      view: window,
      button: 0,
      buttons: 1,
      clientX: x,
      clientY: y,
    }),
  );
  window.dispatchEvent(
    new MouseEvent("mousemove", {
      bubbles: true,
      view: window,
      buttons: 1,
      clientX: x,
      clientY: next,
    }),
  );
  window.dispatchEvent(
    new MouseEvent("mouseup", {
      bubbles: true,
      view: window,
      button: 0,
      clientX: x,
      clientY: next,
    }),
  );
  return Math.abs(panel.getBoundingClientRect().height - __LUMO_TERMINAL_HEIGHT__) <= 1;
})();
