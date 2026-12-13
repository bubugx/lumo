type DockTarget = {
  width: number;
  dragging?: boolean;
  panel?: { position: "left" | "right" | "bottom"; size: number };
};
declare const __LUMO_DOCK__: DockTarget;

(() => {
  const dock = __LUMO_DOCK__;
  let drag: { part: HTMLElement; x: number; y: number; size: number } | undefined;
  const finish = () => {
    if (!drag) return;
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, view: window, button: 0 }));
    drag = undefined;
  };
  const resize = (part: HTMLElement, target: number, vertical: boolean, leading: boolean) => {
    const box = part.getBoundingClientRect();
    const size = vertical ? box.width : box.height;
    if (Math.abs(size - target) <= 1) return true;
    const edge = vertical ? (leading ? box.right : box.left) : box.top;
    const sash = [
      ...document.querySelectorAll<HTMLElement>(
        `.monaco-sash.${vertical ? "vertical" : "horizontal"}`,
      ),
    ].find((node) => {
      const rect = node.getBoundingClientRect();
      return (
        !node.closest(".part") &&
        !node.classList.contains("disabled") &&
        Math.abs((vertical ? rect.left + rect.width / 2 : rect.top + rect.height / 2) - edge) < 8 &&
        (vertical ? rect.height >= box.height - 20 : rect.width >= box.width - 20)
      );
    });
    if (!sash) return false;
    const x = vertical ? edge : box.left + box.width / 2;
    const y = vertical ? box.top + box.height / 2 : edge;
    if (drag?.part !== part) {
      finish();
      drag = { part, x, y, size };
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
    }
    const delta = (target - drag.size) * (leading ? 1 : -1);
    window.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        view: window,
        buttons: 1,
        clientX: drag.x + (vertical ? delta : 0),
        clientY: drag.y + (vertical ? 0 : delta),
      }),
    );
    const next = part.getBoundingClientRect();
    return Math.abs((vertical ? next.width : next.height) - target) <= 1;
  };
  const apply = (dock: DockTarget) => {
    const sidebar = document.querySelector<HTMLElement>(".part.sidebar");
    const editor = document.querySelector<HTMLElement>(".part.editor");
    let ready = true;
    if (dock.width > 0)
      ready =
        !!sidebar?.clientWidth &&
        resize(
          sidebar,
          dock.width,
          true,
          sidebar.getBoundingClientRect().left < (editor?.getBoundingClientRect().left || 0),
        );
    if (dock.panel) {
      const panel = document.querySelector<HTMLElement>(".part.panel");
      ready =
        !!panel?.clientHeight &&
        resize(
          panel,
          dock.panel.size,
          dock.panel.position !== "bottom",
          dock.panel.position === "left",
        ) &&
        ready;
    }
    // End once per gesture: sash mouseup persists layout and notifies the extension host.
    if (!dock.dragging) finish();
    return ready;
  };
  const host = window as Window & {
    __lumoQueueDock?: (target: DockTarget) => void;
    __lumoFinishDock?: () => void;
  };
  host.__lumoFinishDock?.();
  const pending = { frame: 0 };
  host.__lumoFinishDock = () => {
    cancelAnimationFrame(pending.frame);
    pending.frame = 0;
    finish();
  };
  let target = dock;
  let attempts = 0;
  const retry = () => {
    pending.frame = 0;
    if (!apply(target) && ++attempts < 20) pending.frame = requestAnimationFrame(retry);
  };
  // The host already batches pointer moves per paint; a second frame queue makes the grid trail it.
  host.__lumoQueueDock = (next) => {
    cancelAnimationFrame(pending.frame);
    pending.frame = 0;
    target = next;
    attempts = 0;
    retry();
  };
  return apply(dock);
})();
