declare const __LUMO_DOCK__: {
  width: number;
  panel?: { position: "left" | "right" | "bottom"; size: number };
};

(() => {
  const dock = __LUMO_DOCK__;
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
    const delta = (target - size) * (leading ? 1 : -1);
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
        clientX: x + (vertical ? delta : 0),
        clientY: y + (vertical ? 0 : delta),
      }),
    );
    window.dispatchEvent(
      new MouseEvent("mouseup", {
        bubbles: true,
        view: window,
        button: 0,
        clientX: x + (vertical ? delta : 0),
        clientY: y + (vertical ? 0 : delta),
      }),
    );
    const next = part.getBoundingClientRect();
    return Math.abs((vertical ? next.width : next.height) - target) <= 1;
  };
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
  return ready;
})();
