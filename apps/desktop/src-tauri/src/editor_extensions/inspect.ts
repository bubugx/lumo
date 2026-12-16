declare const __LUMO_INSPECT_GEOMETRY__: boolean;

(() => {
  const geometry = (node: Element) => {
    const box = node.getBoundingClientRect();
    const style = node.ownerDocument.defaultView!.getComputedStyle(node);
    return {
      tag: node.tagName,
      ariaLabel: node.getAttribute("aria-label"),
      class: node.className,
      inline: node.getAttribute("style"),
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
      color: style.color,
      background: style.backgroundColor,
    };
  };
  if (__LUMO_INSPECT_GEOMETRY__)
    return {
      containers: [...document.querySelectorAll(".part.editor")].map(geometry),
    };
  const inspect = (doc: Document, depth = 0): unknown => ({
    url: doc.URL,
    ready: doc.readyState,
    hasFocus: doc.hasFocus(),
    timeOrigin: doc.defaultView!.performance.timeOrigin,
    paintFrames: (doc.defaultView as Window & { __lumoEditorFrames?: unknown[] })
      .__lumoEditorFrames,
    serviceWorker: "serviceWorker" in doc.defaultView!.navigator,
    text: doc.body?.innerText.slice(0, 12000),
    body: doc.body && geometry(doc.body),
    focused: doc.activeElement && geometry(doc.activeElement),
    sashes: [...doc.querySelectorAll<HTMLElement>(".monaco-sash")]
      .filter((node) => !node.closest(".part"))
      .map((node) => ({ ...geometry(node), pointerEvents: getComputedStyle(node).pointerEvents })),
    hovers: [...doc.querySelectorAll<HTMLElement>(".monaco-hover")].map((node) => ({
      ...geometry(node),
      text: node.innerText.slice(0, 1200),
      scrollTop: node.scrollTop,
      scrollHeight: node.scrollHeight,
      children: [...node.querySelectorAll("*")]
        .slice(0, 25)
        .map((child) => ({ ...geometry(child), text: child.textContent?.slice(0, 100) })),
    })),
    notifications: [
      ...doc.querySelectorAll<HTMLElement>(".notifications-toasts, .notifications-center"),
    ].map((node) => ({
      ...geometry(node),
      text: node.innerText.slice(0, 1600),
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      messages: [...node.querySelectorAll<HTMLElement>(".notification-list-item-message")].map(
        (message) => ({
          ...geometry(message),
          scrollHeight: message.scrollHeight,
          clientHeight: message.clientHeight,
          overflowY: getComputedStyle(message).overflowY,
        }),
      ),
      actions: [...node.querySelectorAll<HTMLElement>("a.action-label, .monaco-button")].map(
        (action) => {
          const box = action.getBoundingClientRect();
          const hit = doc.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return { ...geometry(action), hit: !!hit && action.contains(hit) };
        },
      ),
    })),
    containers: [
      ...doc.querySelectorAll(
        ".monaco-hover, .part.sidebar, .part.panel, .webview, .extension-readme, .webview-container, .extension-editor, .part.editor, h1",
      ),
    ]
      .slice(0, 15)
      .map(geometry),
    frames:
      depth < 3
        ? [...doc.querySelectorAll("iframe")].map((frame) => {
            try {
              return frame.contentDocument
                ? {
                    element: geometry(frame),
                    parent: frame.parentElement && geometry(frame.parentElement),
                    content: inspect(frame.contentDocument, depth + 1),
                  }
                : { src: frame.src, inaccessible: true };
            } catch {
              return { src: frame.src, inaccessible: true };
            }
          })
        : [],
  });
  return inspect(document);
})();
