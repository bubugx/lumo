// Optional read-only DevTools observation in the ordinary desktop main webview.
// It never replaces App/store/IPC, triggers notifications or clicks a control.
// Paste this function into the real App's inspector, then await observeLumoAcceptance().
async function observeLumoAcceptance() {
  const rect = (node) => {
    if (!node) return null;
    const box = node.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  };
  const visible = (node) => {
    const box = rect(node);
    return box?.width > 0 && box?.height > 0 && !node.closest("[hidden]");
  };
  const notice = [...document.querySelectorAll(".lumo-message")].find(visible);
  const plugins = [];
  for (const node of document.querySelectorAll("[data-plugin-instance]")) {
    if (!visible(node)) continue;
    const image = node.querySelector(".plugin-native-backdrop img");
    let diagnostic;
    try {
      diagnostic = await window.__TAURI_INTERNALS__.invoke("plugin_surface_diagnostic", {
        instance: node.dataset.pluginInstance,
      });
    } catch (error) {
      diagnostic = { unavailable: true };
    }
    plugins.push({
      instance: node.dataset.pluginInstance,
      rect: rect(node),
      retainedSnapshot: !!image,
      snapshotPixels: image
        ? { width: image.naturalWidth, height: image.naturalHeight, complete: image.complete }
        : null,
      diagnostic,
    });
  }
  return {
    native: !!window.__TAURI_INTERNALS__,
    viewport: { width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio },
    notice: notice ? { text: notice.innerText, rect: rect(notice) } : null,
    plugins,
    assistantMessages: [...document.querySelectorAll(".message.assistant")].map((node) => ({
      id: node.id,
      codeCopies: node.querySelectorAll('[aria-label="复制代码"]').length,
      wholeCopy: !!node.querySelector(".copy-response"),
    })),
    observedAt: new Date().toISOString(),
  };
}
