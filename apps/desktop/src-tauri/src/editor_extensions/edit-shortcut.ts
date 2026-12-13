declare const __LUMO_EDIT_ACTION__: "undo" | "redo";

(() => {
  let doc = document;
  try {
    while (doc.activeElement instanceof HTMLIFrameElement && doc.activeElement.contentDocument)
      doc = doc.activeElement.contentDocument;
  } catch {
    return false;
  }
  const target = doc.activeElement;
  if (!target?.closest(".monaco-editor") || target.closest(".find-widget, .monaco-inputbox"))
    return false;
  // AppKit's Undo menu otherwise targets WebKit's DOM history instead of Monaco's model history.
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "z",
      code: "KeyZ",
      keyCode: 90,
      which: 90,
      metaKey: true,
      shiftKey: __LUMO_EDIT_ACTION__ === "redo",
      bubbles: true,
      cancelable: true,
    }),
  );
  return true;
})();
