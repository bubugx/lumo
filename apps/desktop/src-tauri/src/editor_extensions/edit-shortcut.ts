declare const __LUMO_EDIT_ACTION__: "undo" | "redo" | "selectAll";

(() => {
  const action = __LUMO_EDIT_ACTION__;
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
  // AppKit's edit menu otherwise targets the hidden textarea, not the whole Monaco model.
  const selectAll = action === "selectAll";
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: selectAll ? "a" : "z",
      code: selectAll ? "KeyA" : "KeyZ",
      keyCode: selectAll ? 65 : 90,
      which: selectAll ? 65 : 90,
      metaKey: true,
      shiftKey: action === "redo",
      bubbles: true,
      cancelable: true,
    }),
  );
  return true;
})();
