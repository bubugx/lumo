declare const __LUMO_PANEL_WIDTH__: number | null;

(() => {
  const sidebar = document.querySelector<HTMLElement>(".part.sidebar");
  if (!sidebar || sidebar.clientWidth === 0 || sidebar.clientHeight === 0) return null;
  const target = __LUMO_PANEL_WIDTH__;
  if (target != null && Math.abs(sidebar.clientWidth - target) > 1) {
    const bounds = sidebar.getBoundingClientRect();
    const editor = document.querySelector(".part.editor")?.getBoundingClientRect();
    const right = !editor || bounds.left > editor.left;
    const edge = right ? bounds.left : bounds.right;
    const sash = [...document.querySelectorAll<HTMLElement>(".monaco-sash.vertical")].find(
      (node) => {
        const box = node.getBoundingClientRect();
        return (
          !node.closest(".part") &&
          !node.classList.contains("disabled") &&
          box.height >= bounds.height - 20 &&
          Math.abs(box.left + box.width / 2 - edge) < 8
        );
      },
    );
    if (sash) {
      const box = sash.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = bounds.top + bounds.height / 2;
      const delta = (bounds.width - target) * (right ? 1 : -1);
      // Use the pinned workbench's sash so its grid and Monaco resize together.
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
          clientX: x + delta,
          clientY: y,
        }),
      );
      window.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          view: window,
          button: 0,
          clientX: x + delta,
          clientY: y,
        }),
      );
    }
  }
  return sidebar.getBoundingClientRect().width;
})();
