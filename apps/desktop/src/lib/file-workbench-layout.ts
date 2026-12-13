export type FileWorkbenchLayout = {
  files: "left" | "right";
  terminal: "left" | "right" | "bottom";
};
export const defaultFileWorkbenchLayout: FileWorkbenchLayout = {
  files: "right",
  terminal: "bottom",
};
const key = "lumo.file-viewer.layout";
export function readFileWorkbenchLayout(): FileWorkbenchLayout {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "{}");
    return {
      files: value?.files === "left" ? "left" : "right",
      terminal:
        value?.terminal === "left" || value?.terminal === "right" ? value.terminal : "bottom",
    };
  } catch {
    return { ...defaultFileWorkbenchLayout };
  }
}
export function saveFileWorkbenchLayout(value: FileWorkbenchLayout) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Layout remains usable when storage is unavailable. */
  }
}

export type FileWorkbenchModule = "files" | "terminal";
export type FileWorkbenchPosition = "left" | "right" | "bottom";
export function moveFileWorkbenchModule(
  layout: FileWorkbenchLayout,
  module: FileWorkbenchModule,
  position: FileWorkbenchPosition,
): FileWorkbenchLayout {
  if (module === "files") return position === "bottom" ? layout : { ...layout, files: position };
  return { ...layout, terminal: position };
}
