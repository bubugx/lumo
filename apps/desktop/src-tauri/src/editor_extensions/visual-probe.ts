// Included only in debug builds to verify every native paint opportunity during UI regressions.
(() => {
  if (window.top !== window) return;
  const state = window as Window & { __lumoEditorFrames?: unknown[] };
  const frames: unknown[] = (state.__lumoEditorFrames = []);
  const identities = new WeakMap<Element, number>();
  let sequence = 0;
  const frame = () => {
    const editor = document.querySelector(".part.editor");
    const code = editor?.querySelector(".monaco-editor");
    const panel = document.querySelector(".part.panel");
    const sidebar = document.querySelector(".part.sidebar");
    if (editor && code) {
      if (!identities.has(code)) identities.set(code, ++sequence);
      const box = editor.getBoundingClientRect();
      const panelBox = panel?.getBoundingClientRect();
      frames.push({
        time: performance.now(),
        wallTime: Date.now(),
        code: identities.get(code),
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        lines: !!code.querySelector(".view-line"),
        sidebarVisible:
          !!sidebar?.clientWidth &&
          getComputedStyle(sidebar).visibility !== "hidden" &&
          getComputedStyle(sidebar).display !== "none",
        panelVisible:
          !!panel &&
          !!panelBox?.height &&
          getComputedStyle(panel).visibility !== "hidden" &&
          getComputedStyle(panel).display !== "none",
      });
      if (frames.length > 600) frames.shift();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})();
